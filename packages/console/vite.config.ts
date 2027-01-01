import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/** Starts the console of a real Hub instead of the prototype, so the page of a Hub never contains sample data. */
const hubEntry: Plugin = {
  name: 'hub-entry',
  transformIndexHtml: { order: 'pre', handler: (html) => html.replace('/src/main.ts', '/src/hub.ts') },
};

export default defineConfig(({ mode }) => {
  const isHub = mode === 'hub';
  return {
    plugins: [vue(), tailwindcss(), viteSingleFile(), isHub && hubEntry],
    build: { outDir: isHub ? 'dist/hub' : 'dist/demo' },
  };
});
