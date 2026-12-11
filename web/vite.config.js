import { defineConfig } from 'vite';

// The build goes into the Python package, so `python3 -m reportcheck review` needs no Node.
export default defineConfig({
  base: './',
  build: { outDir: '../reportcheck/static', emptyOutDir: true, sourcemap: false },
  server: { host: '127.0.0.1' },
});
