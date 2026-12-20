export const CLOUD_SPEECH = 'elevenlabs.text-to-speech';
export const CLOUD_WORKER = 'ebbe2122-b92e-4881-a46f-622e9c9b3b4e';
export const CLOUD_VERSION = '1.0.0';

export const cloudDefinition = {
  id: CLOUD_SPEECH, providerId: 'elevenlabs', version: CLOUD_VERSION, status: 'published',
  displayName: 'ElevenLabs — narration payante',
  description: 'Envoie le texte à ElevenLabs. Jusqu’à 2 000 caractères facturables selon votre abonnement. Voix choisie par l’administrateur.',
  parameterSchema: {
    type: 'object', additionalProperties: false, required: ['text', 'acceptCost'],
    properties: {
      text: { type: 'string', minLength: 1, maxLength: 2000, title: 'Texte' },
      acceptCost: { type: 'boolean', title: 'J’accepte l’envoi à ElevenLabs et la facturation de cette synthèse',
        description: 'Choisir Oui pour autoriser cette dépense. Sans accord, aucune requête ne sera envoyée.' },
    },
  },
  inputs: [], outputs: [{ name: 'audio', required: true, mimeTypes: ['audio/mpeg'] }],
  dependencies: [], requirements: { gpuRequired: false }, timeoutSeconds: 45,
};
