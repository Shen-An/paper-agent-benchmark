// Test-only stand-in for platform-internal services (mysql, redis, s3, platform-app, model-stub).
// It is attached ONLY to pa-r03-test-platform-net with those network aliases. The sandbox (attached
// only to pa-r03-test-sandbox-net) must neither resolve nor connect to it.
import net from 'node:net';
import http from 'node:http';

let connections = 0;
const ports = [3306, 6379, 8333, 18099, 8080];
for (const port of ports) {
  const server = net.createServer((sock) => {
    connections++;
    sock.on('error', () => {});
    sock.end('FAKE_PLATFORM_SERVICE\n');
  });
  server.on('error', (e) => console.error(`listener ${port} error: ${e.message}`));
  server.listen(port, '0.0.0.0', () => console.log(`platform-listener tcp ${port}`));
}
http.createServer((req, res) => {
  if (req.url === '/__test/stats') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ tcpConnectionsFromOtherContainers: connections }));
  } else {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('FAKE_PLATFORM_SERVICE\n');
  }
}).listen(19000, '0.0.0.0');
