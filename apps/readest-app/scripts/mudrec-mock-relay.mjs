// Мок реле «Мудрец» для ручной проверки и скриншотов. Это не наставник.
// «В дневник» остаётся в статусе ожидания, остальные команды получают короткий ответ.
import http from 'node:http';

const port = Number(process.env.MUDREC_RELAY_PORT || 8765);
const host = '127.0.0.1';
const requests = [];

const sample = (request) =>
  [
    '**Мудрец**',
    '',
    `По цитате «${request.quote.slice(0, 180)}».`,
    '',
    request.thought ? `Ваша мысль: ${request.thought}` : 'Своей мысли вы не дописали — это нормально.',
    '',
    '- Сначала скажите фразу своими словами.',
    '- Потом найдите, с чем автор не спорит вслух.',
    '',
    'Подробнее: [пример](https://example.com)',
  ].join('\n');

const send = (res, status, body) => {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type, accept',
  });
  res.end(payload);
};

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    send(res, 204);
    return;
  }
  const url = new URL(req.url || '/', `http://${host}:${port}`);
  if (req.method === 'POST' && url.pathname === '/command') {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const request = JSON.parse(raw);
      requests.push(request);
      send(res, 202, { request_id: request.request_id, status: 'pending' });
    });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/answers') {
    const answers = requests
      .filter((request) => request.command !== 'В дневник')
      .map((request) => ({
        request_id: request.request_id,
        status: 'answered',
        answer: sample(request),
      }));
    send(res, 200, { answers });
    return;
  }
  send(res, 404, { error: 'not found' });
});

server.listen(port, host, () => {
  console.log(`mock relay http://${host}:${port}`);
});
