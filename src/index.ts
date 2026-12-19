// formular: återanvändbar formulär-Worker för Cloudflare.
//
// En sajt använder paketet i en liten egen Worker:
//
//   import { createFormWorker } from '@digitalhantverk/formular';
//   export default createFormWorker({ forms: [{ path: '/api/kontakt', ... }] });
//
// Adresser, mottagare och nycklar står i sajtens wrangler.jsonc och hemligheter (se README).
import type { Env } from './adapters/cloudflare/env';
import { handleRequest, type Deps } from './adapters/http/handler';
import { crashed, withRay } from './adapters/http/responses';
import { validateConfig, type WorkerConfig } from './domain/form-config';

export interface FormWorker {
  fetch(request: Request, env: Env): Promise<Response>;
}

/**
 * Skapar Workerns fetch-hanterare. Konfigurationen kontrolleras direkt; är den fel kastas ett
 * FormConfigError, så att Workern inte går att publicera eller starta med fel inställningar.
 */
export function createFormWorker(config: WorkerConfig, deps?: Partial<Deps>): FormWorker {
  validateConfig(config);
  const frozen = structuredClone(config);
  return {
    async fetch(request, env) {
      try {
        return await handleRequest(request, env, frozen, {
          // Inslaget i en funktion: fetch måste anropas utan att lösgöras från sitt sammanhang.
          fetch: (input, init) => fetch(input, init),
          now: () => Date.now(),
          uuid: () => crypto.randomUUID(),
          log: (event, details) => console.warn(JSON.stringify({ event, ...details })),
          ...deps,
        });
      } catch (error) {
        return crashed(
          error,
          withRay(
            (event, details) => console.error(JSON.stringify({ event, ...details })),
            request,
          ),
        );
      }
    },
  };
}

export { FormConfigError, validateConfig, RESERVED_FIELDS } from './domain/form-config';
export type {
  WorkerConfig,
  FormConfig,
  FieldConfig,
  TextField,
  TextareaField,
  EmailField,
  TelField,
  DateField,
  SelectField,
  NumberField,
  CheckboxField,
} from './domain/form-config';
export { handleRequest, type Deps } from './adapters/http/handler';
export type { ErrorCode, FormResponse } from './adapters/http/responses';
export { FIELD_LIMITS } from './domain/submission';
export { normalizeEmail } from './domain/email-address';
export { isTestSecret } from './adapters/cloudflare/turnstile';
export type {
  Env,
  RateLimit,
  SendEmail,
  OutgoingEmail,
  EmailAddress,
} from './adapters/cloudflare/env';
