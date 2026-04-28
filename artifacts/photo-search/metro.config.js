const { getDefaultConfig } = require("expo/metro-config");
const path = require("path");
const http = require("http");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "../..");

const config = getDefaultConfig(projectRoot);

config.watchFolders = [workspaceRoot];

config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(workspaceRoot, "node_modules"),
];

config.resolver.blockList = [
  /node_modules\/.pnpm\/@smithy[^/]*\/[^/]*_tmp_[^/]*/,
  /node_modules\/.pnpm\/@aws-sdk[^/]*\/[^/]*_tmp_[^/]*/,
];

const API_SERVER_PORT = 12345;

config.server = config.server || {};
config.server.enhanceMiddleware = (metroMiddleware) => {
  return (req, res, next) => {
    if (req.url && req.url.startsWith("/api-proxy")) {
      const targetPath = req.url.replace(/^\/api-proxy/, "");

      const options = {
        // ⭐ 수정: 환경변수에 API_HOST가 있으면 그걸 쓰고, 없으면 localhost를 씁니다.
        hostname: process.env.API_HOST || "localhost", 
        port: API_SERVER_PORT,
        path: targetPath,
        method: req.method,
        headers: Object.assign({}, req.headers, {
          // ⭐ 수정: 여기 호스트도 변수 처리해줍니다.
          host: `${process.env.API_HOST || "localhost"}:${API_SERVER_PORT}`,
        }),
      };

      delete options.headers["content-length"];

      const proxyReq = http.request(options, (proxyRes) => {
        const headers = Object.assign({}, proxyRes.headers);
        delete headers["transfer-encoding"];

        res.writeHead(proxyRes.statusCode || 200, {
          ...headers,
          "Access-Control-Allow-Origin": req.headers.origin || "*",
          "Access-Control-Allow-Credentials": "true",
          "Access-Control-Allow-Methods":
            "GET,POST,PUT,DELETE,OPTIONS,PATCH",
          "Access-Control-Allow-Headers":
            "Content-Type,Authorization,x-api-key,x-user-id",
        });
        proxyRes.pipe(res, { end: true });
      });

      proxyReq.on("error", (err) => {
        console.error("[API Proxy] Error:", err.message);
        res.writeHead(502);
        res.end(JSON.stringify({ error: "Proxy error: " + err.message }));
      });

      if (req.method !== "GET" && req.method !== "HEAD") {
        req.pipe(proxyReq, { end: true });
      } else {
        proxyReq.end();
      }
    } else {
      metroMiddleware(req, res, next);
    }
  };
};

module.exports = config;
