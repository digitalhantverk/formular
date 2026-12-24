// Exempelkonfiguration: ett kontaktformulär och en tårtbeställning. Används av exempel-Workern
// och testerna, och visar hur en sajt beskriver sina formulär.
import type { WorkerConfig } from '../src/index';

export const exampleConfig: WorkerConfig = {
  clientErrorPath: '/api/formularfel',
  forms: [
    {
      path: '/api/kontakt',
      action: 'kontakt',
      subject: 'Ny förfrågan från hemsidan',
      fields: {
        name: { type: 'text', label: 'Namn', required: true, maxLength: 100 },
        company: { type: 'text', label: 'Företag', maxLength: 100 },
        email: { type: 'email', label: 'E-post', required: true, replyTo: true },
        phone: { type: 'tel', label: 'Telefon' },
        message: { type: 'textarea', label: 'Meddelande', required: true, maxLength: 5000 },
      },
    },
    {
      path: '/api/bestall',
      action: 'bestall',
      subject: 'Ny tårtbeställning',
      fields: {
        name: { type: 'text', label: 'Namn', required: true, maxLength: 100 },
        email: { type: 'email', label: 'E-post', required: true, replyTo: true },
        cake: {
          type: 'select',
          label: 'Tårta',
          required: true,
          options: ['Prinsesstårta', 'Kladdkaka', 'Morotskaka'],
        },
        servings: { type: 'number', label: 'Antal bitar', required: true, min: 6, max: 40 },
        date: { type: 'date', label: 'Datum', required: true, minDaysAhead: 2, maxDaysAhead: 90 },
        gluten_free: { type: 'checkbox', label: 'Glutenfri' },
        note: { type: 'textarea', label: 'Önskemål', maxLength: 1000 },
      },
    },
  ],
};
