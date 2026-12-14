import { defineConfig } from 'vite';
export default defineConfig({
  build: { rollupOptions: { input: ['index.html', 'model.html', 'html-server.html'] } }
});
