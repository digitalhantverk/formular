import { defineConfig } from '@playwright/test';

// E2e: en riktig webbläsare (Chromium) fyller i och skickar formulär till exempel-Workern, som
// körs i Cloudflares lokala körmiljö (workerd). Så prövas det webbläsaren faktiskt gör: Origin,
// Sec-Fetch-Site, formulärets kodning, och att andra sajter inte kan skicka. Turnstile fångas,
// så inget lämnar datorn.
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    trace: 'off',
    // Lokalt i en miljö med en förinstallerad Chromium: PW_CHROMIUM=/sökväg/till/chromium.
    launchOptions: {
      ...(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {}),
      // Båda sajterna ligger på den här datorn, och Chromium stoppar annars anrop mellan dem
      // (Local Network Access) innan de når Workern. På internet finns inget sådant skydd att
      // luta sig mot, så det stängs av här för att pröva Workerns egna kontroller.
      args: [
        '--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessRespectPreflightResults',
      ],
    },
  },
});
