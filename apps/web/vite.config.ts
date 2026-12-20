import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // In development the API is the one of the local Compose stack.
  server: { proxy: Object.fromEntries(['/api', '/oauth', '/.well-known'].map((path) => [path, process.env.API_URL ?? 'http://127.0.0.1:13000'])) },
});
