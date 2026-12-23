import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 默认模型 URL 与表情时长取自 contracts/protocol.json（只读，不修改 contracts）。
// 读取失败时退回与协议 v1.0 一致的内置默认值，保证前端仍可构建。
const FALLBACK_PROTOCOL = {
  protocol_version: '1.0',
  model_url: '/assets/live2d/Cool_Homura/Cool_Homura.model3.json',
  expressions: {
    neutral: { duration_ms: 0 },
    silent: { duration_ms: 1800 },
    look_away: { duration_ms: 2400 },
    serious: { duration_ms: 2400 }
  }
};

function readProtocol() {
  try {
    const path = fileURLToPath(new URL('../contracts/protocol.json', import.meta.url));
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    const expressions = {};
    for (const [name, def] of Object.entries(raw.expressions || {})) {
      expressions[name] = { duration_ms: Number(def && def.duration_ms) || 0 };
    }
    return {
      protocol_version: String(raw.protocol_version || '1.0'),
      model_url: String(raw.model_url || FALLBACK_PROTOCOL.model_url),
      expressions: Object.keys(expressions).length ? expressions : FALLBACK_PROTOCOL.expressions
    };
  } catch (err) {
    console.warn('[vite] 读取 contracts/protocol.json 失败，使用内置默认值：', err.message);
    return FALLBACK_PROTOCOL;
  }
}

const protocol = readProtocol();

const apiProxy = {
  '/api': {
    target: 'http://127.0.0.1:8001',
    changeOrigin: false
  }
};

export default defineConfig({
  root: '.',
  // public/assets/ 下的文件由 Vite 以 /assets/... 直接静态提供，不走代理。
  publicDir: 'public',
  define: {
    __PROTOCOL__: JSON.stringify(protocol)
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: apiProxy
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    proxy: apiProxy
  },
  build: {
    target: 'es2020',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false
  }
});
