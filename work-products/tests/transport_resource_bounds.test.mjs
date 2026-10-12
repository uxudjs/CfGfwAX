import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

globalThis.WebSocket ||= { OPEN: 1, CLOSING: 2, CLOSED: 3 };
const source = await readFile(new URL('../../_worker.js', import.meta.url), 'utf8');
const exports = '转发GRPC帧, 编码GRPC帧, 创建有界下行流, 处理XHTTP请求, 处理gRPC请求, 读取XHTTP首包, 替换响应域名, 读取有界响应字节, 请求优选API, TlsClient, TlsHandshakeParser, TlsRecordParser, sstpConnect, httpsConnect, 编码有界日志';
const worker = await import(`data:text/javascript;base64,${Buffer.from(`${source}\nexport { ${exports} };`).toString('base64')}`);
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const UUID = '11111111-1111-4111-8111-111111111111';
const concat = (...chunks) => new Uint8Array(Buffer.concat(chunks.map(chunk => Buffer.from(chunk))));
function stream(chunks) {
	let index = 0;
	return new ReadableStream({ pull(controller) {
		if (index < chunks.length) controller.enqueue(chunks[index++]);
		else controller.close();
	} });
}
function header(length, flag = 0) {
	const bytes = new Uint8Array(5);
	bytes[0] = flag;
	new DataView(bytes.buffer).setUint32(1, length);
	return bytes;
}
function vless() {
	return concat(new Uint8Array([0]), Buffer.from(UUID.replaceAll('-', ''), 'hex'), new Uint8Array([0, 1, 1, 187, 1, 192, 0, 2, 1]));
}

test('gRPC unsigned lengths, compression, oversize, truncated frames and excessive empty frames fail within bounded reads', async () => {
	for (const bytes of [header(0x80000000), header(0xffffffff), header(4 * 1024 * 1024 + 1), header(1, 1), new Uint8Array([0, 0]), concat(header(2), new Uint8Array([1])), new Uint8Array(5 * 1025)]) {
		let calls = 0;
		await assert.rejects(worker.转发GRPC帧(stream([bytes]).getReader(), () => { calls++; }), /gRPC|Truncated/);
		assert.equal(calls, 0);
	}
});

test('gRPC fragmented and multiple frames preserve exact payloads and accept the frame limit', async () => {
	const expected = [new Uint8Array([1, 2, 3]), new Uint8Array(1000).fill(4)];
	const bytes = concat(header(0), ...expected.map(worker.编码GRPC帧));
	for (const size of [1, 2, 4, 64, bytes.length]) {
		const chunks = [];
		for (let offset = 0; offset < bytes.length; offset += size) chunks.push(bytes.subarray(offset, offset + size));
		const actual = [];
		await worker.转发GRPC帧(stream(chunks).getReader(), payload => { actual.push(payload.slice()); });
		assert.deepEqual(actual, expected);
	}
	let seen = 0;
	await worker.转发GRPC帧(stream([header(4 * 1024 * 1024), new Uint8Array(4 * 1024 * 1024)]).getReader(), payload => { seen = payload.byteLength; });
	assert.equal(seen, 4 * 1024 * 1024);
});

test('gRPC protobuf declared lengths reject truncation, trailing bytes, overflow and unterminated varints', async () => {
	for (const payload of [[10], [10, 2, 1], [10, 0, 1], [10, 128], [10, 255, 255, 255, 255, 16], [10, 128, 128, 128, 128, 128]]) {
		await assert.rejects(worker.转发GRPC帧(stream([concat(header(payload.length), new Uint8Array(payload))]).getReader(), () => {}), /protobuf|Protobuf/);
	}
});

test('bounded downlink waits for consumers and cancellation releases blocked senders exactly once', async () => {
	let closes = 0;
	const { readable, bridge } = worker.创建有界下行流(() => { closes++; });
	let completed = false;
	const sending = bridge.send(new Uint8Array(256 * 1024).fill(7)).then(() => { completed = true; });
	const rejected = assert.rejects(sending, /closed/);
	await tick();
	assert.equal(completed, false);
	const reader = readable.getReader();
	assert.equal((await reader.read()).value.byteLength, 64 * 1024);
	await reader.cancel();
	await rejected;
	bridge.close();
	assert.equal(closes, 1);
});

for (const transport of ['xhttp', 'grpc']) {
	test(`${transport} DNS client cancellation closes its temporary TCP socket and upload`, async () => {
		let down, cancelled = false, closes = 0;
		const first = concat(vless(), new Uint8Array([0, 2, 1, 2]));
		first[18] = 2; first[19] = 0; first[20] = 53;
		const upload = new ReadableStream({ start(c) { c.enqueue(transport === 'grpc' ? worker.编码GRPC帧(first) : first); }, cancel() { cancelled = true; } });
		const socket = {
			readable: new ReadableStream({ start(c) { down = c; } }),
			writable: new WritableStream({ write() { down.enqueue(new Uint8Array([0, 2, 3, 4])); } }),
			close() { closes++; try { down.close(); } catch {} },
		};
		const response = await (transport === 'grpc' ? worker.处理gRPC请求 : worker.处理XHTTP请求)({ body: upload, fetcher: { connect: () => socket } }, UUID);
		const reader = response.body.getReader();
		assert.equal((await reader.read()).done, false);
		if (transport === 'grpc') assert.equal((await reader.read()).done, false, 'wait for DNS data after the gRPC response header');
		await reader.cancel();
		await tick();
		assert.equal(cancelled, true);
		assert.ok(closes >= 1);
		assert.equal(socket.readable.locked, false);
		assert.equal(socket.writable.locked, false);
	});

	test(`${transport} cancelled dial closes sockets that finish opening later without fallback`, async () => {
		let opened, closes = 0, calls = 0;
		const socket = { opened: new Promise(resolve => { opened = resolve; }), readable: new ReadableStream(), writable: new WritableStream(), close() { closes++; } };
		const request = { body: stream([transport === 'grpc' ? worker.编码GRPC帧(vless()) : vless()]), fetcher: { connect() { calls++; return socket; } } };
		const response = await (transport === 'grpc' ? worker.处理gRPC请求 : worker.处理XHTTP请求)(request, UUID, { 连接设置: { TCP并发拨号数: 1, 反代并发拨号数: 1, 预加载竞速拨号: false, 连接保活间隔毫秒: 100000 } });
		await tick();
		await response.body.cancel();
		opened();
		await tick();
		assert.equal(calls, 1);
		assert.equal(closes, 1);
	});

	test(`${transport} fast upstream stops for slow consumers and cancels upload/socket on disconnect`, async () => {
		let pulls = 0, closes = 0, cancelled = false, downstream;
		const upload = new ReadableStream({ start(c) { c.enqueue(transport === 'grpc' ? worker.编码GRPC帧(vless()) : vless()); }, cancel() { cancelled = true; } });
		const socket = {
			opened: Promise.resolve(), closed: new Promise(() => {}),
			readable: new ReadableStream({ start(c) { downstream = c; }, pull(c) { pulls++; c.enqueue(new Uint8Array(16384).fill(pulls % 256)); } }),
			writable: new WritableStream(),
			close() { closes++; try { downstream.close(); } catch {} },
		};
		const request = { body: upload, fetcher: { connect() { return socket; } } };
		const response = await (transport === 'grpc' ? worker.处理gRPC请求 : worker.处理XHTTP请求)(request, UUID, { 连接设置: { TCP并发拨号数: 1, 反代并发拨号数: 1, 预加载竞速拨号: false, 连接保活间隔毫秒: 100000 } });
		await tick();
		const stoppedAt = pulls;
		await tick();
		assert.equal(pulls, stoppedAt);
		assert.ok(pulls <= 8, `unexpected unbounded reads: ${pulls}`);
		const reader = response.body.getReader();
		assert.equal((await reader.read()).done, false);
		await reader.cancel();
		await tick();
		assert.equal(cancelled, true);
		assert.ok(closes >= 1);
		assert.equal(upload.locked, false);
		assert.equal(socket.readable.locked, false);
		assert.equal(socket.writable.locked, false);
	});

	test(`${transport} upload EOF preserves final downstream bytes before remote EOF`, async () => {
		let down, writerClosed = false;
		const socket = {
			opened: Promise.resolve(), closed: new Promise(() => {}),
			readable: new ReadableStream({ start(c) { down = c; } }),
			writable: new WritableStream({ close() { writerClosed = true; down.enqueue(new Uint8Array([7, 8, 9])); down.close(); } }),
			close() {},
		};
		const request = { body: stream([transport === 'grpc' ? worker.编码GRPC帧(vless()) : vless()]), fetcher: { connect: () => socket } };
		const response = await (transport === 'grpc' ? worker.处理gRPC请求 : worker.处理XHTTP请求)(request, UUID, { 连接设置: { TCP并发拨号数: 1, 反代并发拨号数: 1, 预加载竞速拨号: false, 连接保活间隔毫秒: 100000 } });
		const bytes = new Uint8Array(await response.arrayBuffer());
		const payloads = [];
		if (transport === 'grpc') await worker.转发GRPC帧(stream([bytes]).getReader(), payload => { payloads.push(payload); });
		assert.deepEqual(transport === 'grpc' ? concat(...payloads) : bytes, new Uint8Array([0, 0, 7, 8, 9]));
		assert.equal(writerClosed, true);
	});
}

test('gRPC malformed request closes upload and releases keepalive even after downstream close', async () => {
	const set = globalThis.setInterval, clear = globalThis.clearInterval;
	let clears = 0, cancelled = false;
	globalThis.setInterval = () => 99;
	globalThis.clearInterval = id => { assert.equal(id, 99); clears++; };
	try {
		const body = new ReadableStream({ start(c) { c.enqueue(header(0xffffffff)); }, cancel() { cancelled = true; } });
		const response = await worker.处理gRPC请求({ body }, UUID);
		assert.equal((await response.body.getReader().read()).done, true);
		await tick();
		assert.equal(clears, 1);
		assert.equal(cancelled, true);
		assert.equal(body.locked, false);
	} finally { globalThis.setInterval = set; globalThis.clearInterval = clear; }
});

test('XHTTP invalid large first chunks cancel input and large valid first chunks are retained without a header copy', async () => {
	let cancelled = false;
	const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(8 * 1024 * 1024)); }, cancel() { cancelled = true; } });
	assert.equal((await worker.处理XHTTP请求({ body }, UUID)).status, 400);
	assert.equal(cancelled, true);
	const bytes = concat(vless(), new Uint8Array(1024 * 1024).fill(9));
	const parsed = await worker.读取XHTTP首包(stream([bytes]).getReader(), UUID);
	assert.equal(parsed.rawData.buffer, bytes.buffer);
	assert.equal(parsed.rawData.byteLength, 1024 * 1024);
});

test('streamed host replacement handles every byte boundary, UTF-8 and cancellation', async () => {
	const text = '中文 origin.example origin.example/path 🙂';
	const bytes = new TextEncoder().encode(text);
	const response = worker.替换响应域名(new Response(stream(Array.from(bytes, byte => new Uint8Array([byte]))), { headers: { 'Content-Length': bytes.length, ETag: 'old' } }), 'origin.example', 'worker.example');
	assert.equal(await response.text(), text.replaceAll('origin.example', 'worker.example'));
	assert.equal(response.headers.has('content-length'), false);
	assert.equal(response.headers.has('etag'), false);
	let cancelled = false;
	const input = new ReadableStream({ cancel() { cancelled = true; } });
	await worker.替换响应域名(new Response(input), 'old', 'new').body.cancel();
	assert.equal(cancelled, true);
});

test('bounded API bodies stop on oversize and do not reread a consumed response for fallback decoding', async () => {
	let cancelled = false;
	const response = new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(17)); }, cancel() { cancelled = true; } }));
	await assert.rejects(worker.读取有界响应字节(response, 16), /too large/);
	assert.equal(cancelled, true);
	const original = globalThis.fetch;
	try {
		globalThis.fetch = async () => new Response(new Uint8Array([0xff, 0x0a, ...new TextEncoder().encode('192.0.2.1:443')]));
		const [ips] = await worker.请求优选API(['https://api.example']);
		assert.ok(ips.includes('192.0.2.1:443'));
	} finally { globalThis.fetch = original; }
});

test('API concurrency, body timeout and total URL limit are bounded', async () => {
	const original = globalThis.fetch;
	let active = 0, peak = 0, cancelled = false;
	try {
		globalThis.fetch = async () => { active++; peak = Math.max(peak, active); await tick(); active--; return new Response('192.0.2.1:443'); };
		await worker.请求优选API(Array.from({ length: 12 }, (_, i) => `https://api.example/${i}`));
		assert.equal(peak, 3);
		await assert.rejects(worker.请求优选API(new Array(33).fill('https://api.example')), /maximum 32/);
		globalThis.fetch = async (_, { signal }) => new Response(new ReadableStream({ start(c) { signal.addEventListener('abort', () => { cancelled = true; c.error(new Error('aborted')); }); } }));
		await worker.请求优选API(['https://api.example'], '443', 10);
		assert.equal(cancelled, true);
	} finally { globalThis.fetch = original; }
});

test('TLS successful reads remove timeout timers, transcript/handshake/record sizes are bounded', async () => {
	const set = globalThis.setTimeout, clear = globalThis.clearTimeout;
	let clears = 0;
	globalThis.setTimeout = () => 42;
	globalThis.clearTimeout = id => { assert.equal(id, 42); clears++; };
	try {
		const client = new worker.TlsClient({}, { timeout: 30000 });
		client.handshakeComplete = true;
		await client.readChunk({ read: async () => ({ done: true }) });
		assert.equal(clears, 1);
		assert.throws(() => client.recordHandshake(new Uint8Array(1024 * 1024 + 1)), /too large/);
		const parser = new worker.TlsHandshakeParser();
		parser.feed(new Uint8Array([1, 255, 255, 255]));
		assert.throws(() => parser.next(), /too large/);
		const records = new worker.TlsRecordParser();
		records.feed(new Uint8Array([23, 3, 3, 255, 255]));
		assert.throws(() => records.next(), /too large/);
	} finally { globalThis.setTimeout = set; globalThis.clearTimeout = clear; }
});

test('custom HTTPS response reads only on pull and cancellation closes its TLS socket', async () => {
	const handshake = worker.TlsClient.prototype.handshake, read = worker.TlsClient.prototype.read, write = worker.TlsClient.prototype.write;
	let reads = 0, closes = 0;
	worker.TlsClient.prototype.handshake = async function () { this.handshakeComplete = true; this.isTls13 = true; this.cipherSuite = 0x1301; };
	worker.TlsClient.prototype.write = async () => {};
	worker.TlsClient.prototype.read = async () => { reads++; return reads === 1 ? new TextEncoder().encode('HTTP/1.1 200 OK\r\n\r\n') : new Uint8Array([reads]); };
	try {
		const socket = { opened: Promise.resolve(), close() { closes++; } };
		const tunnel = await worker.httpsConnect('192.0.2.1', 443, null, () => socket, { hostname: '192.0.2.2', port: 443 });
		await tick();
		assert.equal(reads, 1);
		const reader = tunnel.readable.getReader();
		assert.deepEqual((await reader.read()).value, new Uint8Array([2]));
		await tick();
		assert.equal(reads, 2);
		await reader.cancel();
		assert.equal(closes, 1);
	} finally { worker.TlsClient.prototype.handshake = handshake; worker.TlsClient.prototype.read = read; worker.TlsClient.prototype.write = write; }
});

test('SSTP normal negotiation, pull backpressure, chunked upload, final FIN data and cleanup', async () => {
	const ppp = (protocol, code, payload = []) => {
		const bytes = new Uint8Array(12 + payload.length), view = new DataView(bytes.buffer);
		bytes.set([16, 0, 0, bytes.length, 255, 3]);
		view.setUint16(6, protocol); bytes[8] = code; bytes[9] = 1; view.setUint16(10, 4 + payload.length); bytes.set(payload, 12);
		return bytes;
	};
	let down, sourcePort, closes = 0;
	const writes = [];
	const incoming = (flags, payload = [], sequence = 100) => {
		const bytes = new Uint8Array(48 + payload.length), view = new DataView(bytes.buffer);
		bytes.set([16, 0, 0, bytes.length, 255, 3, 0, 33, 69]);
		bytes[17] = 6; view.setUint16(28, 443); view.setUint16(30, sourcePort); view.setUint32(32, sequence);
		bytes[40] = 80; bytes[41] = flags; bytes.set(payload, 48);
		return bytes;
	};
	const socket = {
		opened: Promise.resolve(),
		readable: new ReadableStream({ start(c) {
			down = c;
			c.enqueue(concat(new TextEncoder().encode('HTTP/1.1 200 OK\r\n\r\n'), ppp(0xc021, 1), ppp(0xc021, 2), ppp(0x8021, 2, [3, 6, 192, 0, 2, 10])));
		} }, { highWaterMark: 0 }),
		writable: new WritableStream({ write(bytes) {
			writes.push(bytes.slice());
			if (bytes[0] === 16 && bytes[41] === 2) {
				sourcePort = new DataView(bytes.buffer, bytes.byteOffset).getUint16(28);
				down.enqueue(incoming(0x12));
			}
		} }),
		close() { closes++; },
	};
	const tunnel = await worker.sstpConnect({ hostname: 'proxy.example', port: 443 }, '192.0.2.1', 443, () => socket);
	const before = writes.length;
	down.enqueue(incoming(0x18, [1, 2, 3], 101));
	await tick();
	assert.equal(writes.length, before, 'no ACK/reads before consumer demand');
	const reader = tunnel.readable.getReader();
	assert.deepEqual((await reader.read()).value, new Uint8Array([1, 2, 3]));
	assert.equal(writes.at(-1)[41], 0x10);
	const writer = tunnel.writable.getWriter();
	const input = new Uint8Array(4000).fill(7);
	const offset = writes.length;
	await writer.write(input);
	assert.deepEqual(concat(...writes.slice(offset).map(frame => frame.subarray(48))), input);
	assert.equal(writes.length - offset, 3);
	assert.ok(writes.slice(offset).every(frame => frame.byteLength <= 1448));
	down.enqueue(incoming(0x11, [4, 5], 104));
	assert.deepEqual((await reader.read()).value, new Uint8Array([4, 5]));
	assert.equal((await reader.read()).done, true);
	await tunnel.closed;
	assert.equal(writes.at(-1)[41], 0x11);
	assert.equal(closes, 1);
	assert.equal(socket.readable.locked, false);
	assert.equal(socket.writable.locked, false);
});

test('SSTP rejects overlong HTTP handshake headers and releases the failed socket', async () => {
	let closes = 0;
	const socket = { opened: Promise.resolve(), readable: stream([new TextEncoder().encode('HTTP/1.1 200 OK\r\nX: ' + 'a'.repeat(9000) + '\r\n\r\n')]), writable: new WritableStream(), close() { closes++; } };
	await assert.rejects(worker.sstpConnect({ hostname: 'proxy.example', port: 443 }, '192.0.2.1', 443, () => socket), /headers too large/);
	assert.equal(closes, 1);
	assert.equal(socket.readable.locked, false);
	assert.equal(socket.writable.locked, false);
});

test('KV log trimming preserves order and JSON formatting while bounding UTF-8 bytes', () => {
	const logs = [{ message: 'first' }, { message: '中'.repeat(10) }, { message: 'last' }];
	assert.equal(worker.编码有界日志(logs, 4096), JSON.stringify(logs, null, 2));
	const trimmed = worker.编码有界日志(logs, 60);
	assert.ok(new TextEncoder().encode(trimmed).byteLength <= 60);
	assert.deepEqual(JSON.parse(trimmed), [logs[2]]);
	assert.equal(worker.编码有界日志([{ message: 'a'.repeat(1000) }], 100), '[]');
});

test('connection resource settings clamp maxima and malformed encoded paths return HTTP 400', async () => {
	const settings = worker.解析连接设置({ TCP_CONCURRENT_DIAL: 1e20, PROXY_CONCURRENT_DIAL: 1e20, KEEPALIVE_INTERVAL: 1e20 });
	assert.equal(settings.TCP并发拨号数, 6);
	assert.equal(settings.反代并发拨号数, 6);
	assert.equal(settings.连接保活间隔毫秒, 2147483647);
	const request = new Request('https://worker.example/%ZZ');
	Object.defineProperty(request, 'cf', { value: { colo: 'TEST' } });
	assert.equal((await worker.default.fetch(request, { ADMIN: 'test-password' }, {})).status, 400);
});
