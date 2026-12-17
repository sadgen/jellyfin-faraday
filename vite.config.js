import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pkg from './package.json' with { type: 'json' };

const projectRoot = fileURLToPath(new URL('.', import.meta.url));

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  // 读取 .env / .env.local（不入库，避免泄露私有域名）
  const env = loadEnv(mode, process.cwd(), '');

  // 反向代理访问的主机白名单（逗号分隔）。
  // Vite 5.4+ 默认拦截非 localhost 的 Host 头（防 DNS 重绑定）；
  // 局域网 IP 直连不受影响。未配置时不传该选项，保持默认行为。
  const allowedHosts = (env.VITE_ALLOWED_HOSTS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const hostAllowlist = allowedHosts.length > 0 ? { allowedHosts } : {};

  return {
    plugins: [react()],
    // 多入口：主页面 index.html；floats.html 供桌面壳的壳级浮层窗口加载
    // （普通网页版不会打开它，仅共享同一份构建产物与组件代码）
    build: {
      rollupOptions: {
        input: {
          main: resolve(projectRoot, 'index.html'),
          floats: resolve(projectRoot, 'floats.html')
        }
      }
    },
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      // 每次构建唯一的构建号（YYYYMMDDHHMMSS）：线上排障时在控制台读
      // window.__FARADAY_BUILD__ 即可判定浏览器实际加载的是哪份构建
      // （生产 preview 无热刷新，防"改了没生效"误判）
      __APP_BUILD_ID__: JSON.stringify(new Date().toISOString().replace(/\D/g, '').slice(0, 14))
    },
    server: {
      port: 5173,
      host: true,
      ...hostAllowlist
    },
    preview: {
      port: 3000,
      host: true,
      ...hostAllowlist
    },
    test: {
      environment: 'happy-dom',
      globals: true
    }
  };
});
