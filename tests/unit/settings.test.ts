// Inställningarna läses ur Workerns miljö en gång per anrop och blir ett färdigt objekt, eller
// ingenting alls ("parse, don't validate"). Saknas något skickas inget (hellre stängt än öppet).
import { describe, expect, it } from 'vitest';
import { readMode, readSettings } from '../../src/adapters/cloudflare/settings';
import type { Env } from '../../src/index';
import { ORIGIN, REAL_SECRET, TEST_SECRET, limiter } from '../helpers';

const email = { async send() {} };

function env(overrides: Partial<Env> = {}): Env {
  return {
    ALLOWED_ORIGINS: ORIGIN,
    TURNSTILE_HOSTNAMES: 'exempel.pages.dev',
    TURNSTILE_SECRET_KEY: REAL_SECRET,
    RL_CLIENT: limiter(),
    RL_GLOBAL: limiter(),
    ...overrides,
  };
}

const sendEnv = {
  MODE: 'send',
  MAIL_FROM: 'formular@exempel.se',
  MAIL_TO: 'agare@example.com',
  EMAIL: email,
} satisfies Partial<Env>;

describe('readSettings', () => {
  it('torrläge när MODE saknas eller är något annat än exakt "send"', () => {
    for (const MODE of [undefined, '', 'SEND', ' send', 'skicka']) {
      expect(readSettings(env({ MODE }))?.mode).toBe('dry-run');
    }
  });

  it('listorna trimmas, görs till gemener och tomma poster tas bort', () => {
    const settings = readSettings(
      env({ ALLOWED_ORIGINS: ' HTTPS://A.se , ,https://b.se', TURNSTILE_HOSTNAMES: 'A.se,' }),
    );
    expect(settings?.allowedOrigins).toEqual(['https://a.se', 'https://b.se']);
    expect(settings?.turnstile.hostnames).toEqual(['a.se']);
  });

  it('testnycklar godtas bara i torrläge, och då behövs inga värdnamn', () => {
    const dry = readSettings(env({ TURNSTILE_SECRET_KEY: TEST_SECRET, TURNSTILE_HOSTNAMES: '' }));
    expect(dry?.turnstile).toEqual({ secret: TEST_SECRET, hostnames: [], allowTestSecret: true });
    expect(readSettings(env(sendEnv))?.turnstile.allowTestSecret).toBe(false);
  });

  it('skarpt läge får färdiga mejlinställningar med kontrollerade adresser', () => {
    const settings = readSettings(env({ ...sendEnv, MAIL_TO: ' Agare@Example.COM ' }));
    expect(settings).toMatchObject({
      mode: 'send',
      mail: {
        binding: email,
        from: 'formular@exempel.se',
        to: 'Agare@example.com',
        siteName: 'Hemsidan',
      },
    });
  });

  it('sajtens namn rensas och kortas, och ett ogiltigt namn blir "Hemsidan"', () => {
    const siteName = (SITE_NAME: string) => {
      const settings = readSettings(env({ ...sendEnv, SITE_NAME }));
      return settings?.mode === 'send' ? settings.mail.siteName : null;
    };
    expect(siteName('  Digital Hantverk ')).toBe('Digital Hantverk');
    expect(siteName('a'.repeat(60))).toBe('a'.repeat(60));
    expect(siteName('a'.repeat(61))).toBe('Hemsidan');
    expect(siteName('Rad\nbrytning')).toBe('Hemsidan');
  });

  it('en testnyckel i skarpt läge läses, men med allowTestSecret: false', () => {
    const settings = readSettings(env({ ...sendEnv, TURNSTILE_SECRET_KEY: TEST_SECRET }));
    expect(settings).not.toBeNull();
    expect(settings?.turnstile.allowTestSecret).toBe(false);
  });

  it('readMode: skarpt läge bara när MODE är exakt "send"', () => {
    expect(readMode({ MODE: 'send' })).toBe('send');
    for (const MODE of [undefined, '', 'SEND', ' send', 'dry-run']) {
      expect(readMode({ MODE })).toBe('dry-run');
    }
  });

  it.each<[string, Partial<Env>]>([
    ['hemlig nyckel saknas', { TURNSTILE_SECRET_KEY: undefined }],
    ['hemlig nyckel är bara mellanslag', { TURNSTILE_SECRET_KEY: '  ' }],
    ['inga tillåtna adresser', { ALLOWED_ORIGINS: ' , ' }],
    ['riktig nyckel utan värdnamn', { TURNSTILE_HOSTNAMES: '' }],
    ['hastighetsgräns per besökare saknas', { RL_CLIENT: undefined }],
    ['gemensam hastighetsgräns saknas', { RL_GLOBAL: undefined }],
    ['skarpt läge utan mejlbindning', { ...sendEnv, EMAIL: undefined }],
    ['skarpt läge utan avsändare', { ...sendEnv, MAIL_FROM: undefined }],
    ['skarpt läge med ogiltig avsändare', { ...sendEnv, MAIL_FROM: 'formular@exempel' }],
    ['skarpt läge utan mottagare', { ...sendEnv, MAIL_TO: undefined }],
    ['skarpt läge med ogiltig mottagare', { ...sendEnv, MAIL_TO: 'agare@' }],
  ])('ingenting när %s', (_case, overrides) => {
    expect(readSettings(env(overrides))).toBeNull();
  });
});
