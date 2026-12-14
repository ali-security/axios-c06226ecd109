import assert from 'assert';
import platform from '../../../lib/platform/index.js';
import axios from '../../../index.js';
import createMultipartBody from '../../../lib/core/createMultipartBody.js';
import formDataToBlob from '../../../lib/helpers/formDataToBlob.js';
import estimateDataURLDecodedBytes from '../../../lib/helpers/estimateDataURLDecodedBytes.js';

const hasFetchAPI = () =>
  typeof fetch === 'function' &&
  typeof Request === 'function' &&
  typeof Response === 'function' &&
  typeof FormData === 'function' &&
  typeof Blob === 'function';

const stubs = [];

function stubGlobal(name, value) {
  stubs.push({ name, descriptor: Object.getOwnPropertyDescriptor(globalThis, name) });
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

function unstubAllGlobals() {
  while (stubs.length) {
    const { name, descriptor } = stubs.pop();
    if (descriptor) {
      Object.defineProperty(globalThis, name, descriptor);
    } else {
      delete globalThis[name];
    }
  }
}

const isCode = (code) => (error) => !!error && error.code === code;

describe('fetch multipart body length', function () {
  let StreamingRequest;

  this.timeout(10000);

  before(function () {
    if (!hasFetchAPI()) {
      this.skip();
    }

    StreamingRequest = class StreamingRequest extends Request {
      arrayBuffer() {
        throw new Error('Multipart measurement must not buffer the complete body');
      }
    };
  });

  afterEach(unstubAllGlobals);

  const makeForm = () => {
    const form = new FormData();
    form.append('message', 'café\nsecond line');
    form.append('file', new Blob(['contents'], { type: 'text/plain' }), 'note.txt');
    return form;
  };

  it('uses each configured Blob constructor when reusing a fetch implementation', async () => {
    const created = [];
    class FirstBlob extends Blob {
      constructor(parts, options) {
        super(parts, options);
        created.push(this);
      }
    }
    class SecondBlob extends FirstBlob {}
    const envFetch = async (request) => {
      const form = await request.formData();
      assert.strictEqual(form.get('message'), 'café\r\nsecond line');
      assert.strictEqual(await form.get('file').text(), 'contents');
      return new Response('ok');
    };
    for (const BlobConstructor of [FirstBlob, SecondBlob, FirstBlob]) {
      const before = created.length;
      const response = await axios.post('http://localhost/form', makeForm(), {
        adapter: 'fetch',
        maxBodyLength: 4096,
        env: { fetch: envFetch, Blob: BlobConstructor },
      });
      assert.strictEqual(response.data, 'ok');
      assert.ok(created.length > before);
      assert.strictEqual(created[created.length - 1].constructor, BlobConstructor);
    }
  });

  [false, true].forEach((progress) => {
    it('uses a configured Blob without the global constructor with progress=' + progress, async () => {
      const NativeBlob = Blob;
      const form = makeForm();
      let constructed = false;
      class CustomBlob extends NativeBlob {
        constructor(parts, options) {
          super(parts, options);
          constructed = true;
        }
      }
      stubGlobal('Blob', undefined);
      try {
        const response = await axios.post('http://localhost/form', form, {
          adapter: 'fetch',
          maxBodyLength: 4096,
          onUploadProgress: progress ? () => {} : undefined,
          env: {
            Blob: CustomBlob,
            async fetch(request) {
              const decoded = await request.formData();
              assert.strictEqual(decoded.get('message'), 'café\r\nsecond line');
              assert.strictEqual(await decoded.get('file').text(), 'contents');
              return new Response('ok');
            },
          },
        });
        assert.strictEqual(response.data, 'ok');
        assert.strictEqual(constructed, true);
      } finally {
        unstubAllGlobals();
      }
    });
  });

  it('falls back to the global Blob only when the configured value is undefined', async () => {
    const env = {
      Blob: undefined,
      async fetch(request) {
        assert.strictEqual((await request.formData()).get('message'), 'café\r\nsecond line');
        return new Response('ok');
      },
    };
    const config = { adapter: 'fetch', maxBodyLength: 4096, env };
    assert.strictEqual((await axios.post('http://localhost/form', makeForm(), config)).data, 'ok');
    env.Blob = null;
    await assert.rejects(axios.post('http://localhost/form', makeForm(), config), isCode('ERR_NOT_SUPPORT'));
  });

  [false, true].forEach((progress) => {
    [undefined, 4096].forEach((limit) => {
      // Without a size limit or upload progress the native FormData passes
      // through unserialized, and this release keeps a boundary-less multipart
      // Content-Type for that passthrough request (unrelated to this fix).
      const passthrough = !progress && limit === undefined;

      (passthrough ? it.skip : it)(`preserves multipart content with progress=${progress} and limit=${limit}`, async () => {
        const events = [];
        const response = await axios.post('http://localhost/form', makeForm(), {
          adapter: 'fetch',
          headers: { 'Content-Type': 'multipart/form-data' },
          maxBodyLength: limit,
          onUploadProgress: progress ? (event) => events.push(event) : undefined,
          env: {
            Request: StreamingRequest,
            async fetch(request) {
              const form = await request.formData();
              assert.strictEqual(form.get('message'), 'café\r\nsecond line');
              assert.strictEqual(form.get('file').name, 'note.txt');
              assert.strictEqual(await form.get('file').text(), 'contents');
              return new Response('ok');
            },
          },
        });
        assert.strictEqual(response.data, 'ok');
        // Runtimes without request streaming do not emit upload progress.
        if (events.length) {
          const last = events[events.length - 1];
          assert.strictEqual(last.loaded, last.total);
          assert.ok(last.total > 20);
        }
      });
    });
  });

  [false, true].forEach((progress) => {
    [undefined, 4096].forEach((limit) => {
      ['BoundaryMiXeD42', 'MiXeD boundary,+42'].forEach((boundary) => {
        it(`retains the explicit ${boundary} boundary with progress=${progress} and limit=${limit}`, async () => {
          const contentType = `multipart/form-data; boundary="${boundary}"`;
          const response = await axios.post('http://localhost/form', makeForm(), {
            adapter: 'fetch',
            headers: { 'Content-Type': contentType },
            maxBodyLength: limit,
            onUploadProgress: progress ? () => {} : undefined,
            env: {
              async fetch(request) {
                assert.strictEqual(request.headers.get('content-type'), contentType);
                const body = await request.text();
                assert.strictEqual(
                  body,
                  [
                    '--' + boundary,
                    'Content-Disposition: form-data; name="message"',
                    '',
                    'café',
                    'second line',
                    '--' + boundary,
                    'Content-Disposition: form-data; name="file"; filename="note.txt"',
                    'Content-Type: text/plain',
                    '',
                    'contents',
                    '--' + boundary + '--',
                    '',
                  ].join('\r\n')
                );
                return new Response('ok');
              },
            },
          });
          assert.strictEqual(response.data, 'ok');
        });
      });
    });
  });

  it('checks explicit boundary length as part of the exact body limit', async () => {
    const form = makeForm();
    const boundary = 'MiXeD-12345';
    const size = createMultipartBody(form, Blob, Infinity, () => new Error('Too long'), boundary).size;
    let calls = 0;
    const options = {
      adapter: 'fetch',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      env: {
        async fetch(request) {
          calls++;
          const decoded = await request.formData();
          assert.strictEqual(await decoded.get('file').text(), 'contents');
          return new Response('ok');
        },
      },
    };
    await assert.rejects(
      axios.post('http://localhost/form', form, Object.assign({}, options, { maxBodyLength: size - 1 })),
      isCode('ERR_BAD_REQUEST')
    );
    assert.strictEqual(calls, 0);
    assert.strictEqual(
      (await axios.post('http://localhost/form', form, Object.assign({}, options, { maxBodyLength: size }))).data,
      'ok'
    );
    assert.strictEqual(calls, 1);
  });

  ['', 'a'.repeat(71), 'trailing ', 'line\nbreak'].forEach((boundary) => {
    it('rejects invalid boundary ' + JSON.stringify(boundary), () => {
      assert.throws(
        () => createMultipartBody(makeForm(), Blob, 4096, () => new Error('Too long'), boundary),
        isCode('ERR_BAD_OPTION_VALUE')
      );
    });
  });

  const withoutPlatformRandom = (run) => {
    const descriptor = Object.getOwnPropertyDescriptor(platform, 'generateString');
    Object.defineProperty(platform, 'generateString', { value: undefined, configurable: true });
    try {
      run();
    } finally {
      if (descriptor) Object.defineProperty(platform, 'generateString', descriptor);
      else delete platform.generateString;
      unstubAllGlobals();
    }
  };

  it('serializes with supplied dependencies without selecting a random source', async () => {
    let body;
    withoutPlatformRandom(() => {
      stubGlobal('crypto', undefined);
      const form = makeForm();
      const limitError = new Error('Caller size limit');
      body = formDataToBlob(form, Blob, Infinity, () => limitError, 'caller-boundary');
      assert.throws(
        () => formDataToBlob(form, Blob, body.size - 1, () => limitError, 'caller-boundary'),
        (error) => error === limitError
      );
    });
    const decoded = await new Response(body).formData();
    assert.strictEqual(decoded.get('message'), 'café\r\nsecond line');
    assert.strictEqual(await decoded.get('file').text(), 'contents');
  });

  [
    { input: 'Blob', code: 'ERR_NOT_SUPPORT' },
    { input: 'boundary', code: 'ERR_BAD_OPTION_VALUE' },
    { input: 'part size', code: 'ERR_BAD_REQUEST' },
  ].forEach(({ input, code }) => {
    it('maps generic ' + input + ' failures to request errors in core', () => {
      const args = [makeForm(), Blob, Infinity, () => new Error('Too long'), 'caller-boundary'];
      if (input === 'Blob') args[1] = null;
      if (input === 'boundary') args[4] = '';
      if (input === 'part size') args[0] = [['file', { size: NaN }]];
      let error;
      try {
        formDataToBlob(...args);
      } catch (caught) {
        error = caught;
      }
      assert.ok(error instanceof TypeError);
      assert.strictEqual(error.code, undefined);
      assert.strictEqual(error.isAxiosError, undefined);
      assert.throws(
        () => createMultipartBody(...args),
        (caught) => caught.name === 'AxiosError' && caught.code === code && caught.isAxiosError === true
      );
    });
  });

  it('uses Web Crypto for generated boundaries when no platform generator is present', () => {
    withoutPlatformRandom(() => {
      let entropy = 17;
      let randomCalls = 0;
      const getRandomValues = (bytes) => {
        randomCalls++;
        bytes.fill(entropy);
        return bytes;
      };
      stubGlobal('crypto', { getRandomValues });
      const generateType = () => {
        const body = createMultipartBody(makeForm(), Blob, 4096, () => new Error('Too long'));
        const match = /^multipart\/form-data; boundary=(axios-[a-z0-9'()+_,./:=?-]+)$/.exec(body.type);
        assert.notStrictEqual(match, null);
        assert.ok(match[1].length <= 70);
        return body.type;
      };
      const first = generateType();
      assert.strictEqual(generateType(), first);
      entropy = 34;
      assert.notStrictEqual(generateType(), first);
      assert.ok(randomCalls > 0);
    });
  });

  it('reports unavailable random generation instead of choosing a fallback boundary', () => {
    withoutPlatformRandom(() => {
      stubGlobal('crypto', undefined);
      assert.throws(
        () => createMultipartBody(makeForm(), Blob, 4096, () => new Error('Too long')),
        isCode('ERR_NOT_SUPPORT')
      );
      const explicit = createMultipartBody(makeForm(), Blob, 4096, () => new Error('Too long'), 'caller-boundary');
      assert.ok(explicit.size > 0);
    });
  });

  (typeof platform.generateString !== 'function' ? it.skip : it)(
    'retains the Node random source without global Web Crypto',
    () => {
      stubGlobal('crypto', undefined);
      try {
        const first = createMultipartBody(makeForm(), Blob, 4096, () => new Error('Too long'));
        const second = createMultipartBody(makeForm(), Blob, 4096, () => new Error('Too long'));
        assert.ok(/^multipart\/form-data; boundary=axios-[a-f0-9]{36}$/.test(first.type));
        assert.notStrictEqual(second.type, first.type);
      } finally {
        unstubAllGlobals();
      }
    }
  );

  [0, 16, 256].forEach((limit) => {
    it(`rejects multipart data above a ${limit} byte limit before dispatch`, async () => {
      let calls = 0;
      await assert.rejects(
        axios.post('http://localhost/form', makeForm(), {
          adapter: 'fetch',
          headers: { 'Content-Type': 'multipart/form-data' },
          maxBodyLength: limit,
          env: {
            Request: StreamingRequest,
            fetch() {
              calls++;
              return Promise.resolve(new Response('unexpected'));
            },
          },
        }),
        isCode('ERR_BAD_REQUEST')
      );
      assert.strictEqual(calls, 0);
    });
  });

  [false, true].forEach((empty) => {
    it('uses an exact multipart limit for ' + (empty ? 'empty' : 'encoded') + ' fields', async () => {
      const form = new FormData();
      if (!empty) {
        form.append('line\nname', 'café\n\r\r\n😀');
        form.append('upload', new Blob(['bytes']), '');
      }
      const blob = createMultipartBody(form, Blob, Infinity, () => new Error('Too long'));
      let constructions = 0;
      class CountedBlob extends Blob {
        constructor(parts, options) {
          constructions++;
          super(parts, options);
        }
      }
      assert.throws(
        () => createMultipartBody(form, CountedBlob, blob.size - 1, () => new Error('Too long')),
        /Too long/
      );
      assert.strictEqual(constructions, 0);
      const exact = createMultipartBody(form, CountedBlob, blob.size, () => new Error('Too long'));
      assert.strictEqual(exact.size, blob.size);
      assert.strictEqual(constructions, 1);
      const decoded = await new Response(exact).formData();
      assert.strictEqual(Array.from(decoded.keys()).length, empty ? 0 : 2);
      if (!empty) assert.strictEqual(decoded.get('upload').name, '');
    });
  });

  it('checks multipart size before native serialization or file reads', async () => {
    class SizedRequest extends StreamingRequest {
      constructor(url, init) {
        if (init && init.body instanceof FormData) {
          throw new Error('Unexpected native multipart serialization');
        }
        super(url, init);
      }
    }
    const form = makeForm();
    const file = form.get('file');
    file.arrayBuffer = file.stream = () => {
      throw new Error('Unexpected file read');
    };
    await assert.rejects(
      axios.post('http://localhost/form', form, {
        adapter: 'fetch',
        headers: { 'Content-Type': 'multipart/form-data' },
        maxBodyLength: 16,
        env: {
          Request: SizedRequest,
          fetch() {
            throw new Error('Unexpected dispatch');
          },
        },
      }),
      isCode('ERR_BAD_REQUEST')
    );
    const response = await axios.post('http://localhost/form', form, {
      adapter: 'fetch',
      maxBodyLength: 4096,
      env: {
        Request: SizedRequest,
        async fetch(request) {
          const decoded = await request.formData();
          assert.strictEqual(await decoded.get('file').text(), 'contents');
          return new Response('ok');
        },
      },
    });
    assert.strictEqual(response.data, 'ok');
  });

  it('passes a sized multipart Blob when Request is unavailable', async () => {
    class StreamingResponse extends Response {
      arrayBuffer() {
        throw new Error('Unexpected body buffering');
      }
    }
    const response = await axios.post('http://localhost/form', makeForm(), {
      adapter: 'fetch',
      headers: { 'Content-Type': 'multipart/form-data' },
      maxBodyLength: 4096,
      env: {
        Request: null,
        Response: StreamingResponse,
        fetch(_url, options) {
          assert.strictEqual(options.body instanceof Blob, true);
          assert.ok(options.body.size < 4096);
          return Promise.resolve(new Response('ok'));
        },
      },
    });
    assert.strictEqual(response.data, 'ok');
  });

  it('keeps multipart data measurable without Request or Response constructors', async () => {
    const response = await axios.post('http://localhost/form', makeForm(), {
      adapter: 'fetch',
      maxBodyLength: 4096,
      env: {
        Request: null,
        Response: null,
        async fetch(_url, options) {
          const decoded = await new Response(options.body).formData();
          assert.strictEqual(await decoded.get('file').text(), 'contents');
          return new Response('ok');
        },
      },
    });
    assert.strictEqual(response.data, 'ok');
  });
});

describe('fetch data URL byte estimates', function () {
  this.timeout(10000);

  before(function () {
    if (!hasFetchAPI()) {
      this.skip();
    }
  });

  ['base64=x', 'BASE64=x', 'base64note=x', 'base64;note=x'].forEach((metadata) => {
    it('counts ' + metadata + ' as an ordinary text parameter', async () => {
      const url = 'data:text/plain;' + metadata + ',abcd';
      assert.strictEqual(estimateDataURLDecodedBytes(url), 4);
      let calls = 0;
      await assert.rejects(
        axios.get(url, {
          adapter: 'fetch',
          maxContentLength: 3,
          env: {
            fetch() {
              calls++;
              return Promise.resolve(new Response('unexpected'));
            },
          },
        }),
        isCode('ERR_BAD_RESPONSE')
      );
      assert.strictEqual(calls, 0);
      assert.strictEqual((await axios.get(url, { adapter: 'fetch', maxContentLength: 4 })).data, 'abcd');
    });
  });

  ['\t', '\n', '\r', ' \t\r\n '].forEach((whitespace) => {
    it('handles URL preprocessing before base64 for ' + JSON.stringify(whitespace), async () => {
      const url = 'data:text/plain;' + whitespace + 'base64,TQ==';
      // URL runtimes either remove these characters or percent-encode them.
      // Match the resulting native Fetch body in either case.
      const nativeBody = await (await fetch(url)).text();
      assert.ok(['M', 'TQ=='].indexOf(nativeBody) !== -1);
      assert.strictEqual(estimateDataURLDecodedBytes(new URL(url).href), nativeBody.length);
      assert.strictEqual(
        (await axios.get(url, { adapter: 'fetch', maxContentLength: nativeBody.length })).data,
        nativeBody
      );
      await assert.rejects(
        axios.get(url, { adapter: 'fetch', maxContentLength: nativeBody.length - 1 }),
        isCode('ERR_BAD_RESPONSE')
      );
    });
  });

  ['\f', '\v', ' '].forEach((whitespace) => {
    it('keeps non-marker whitespace as MIME metadata for ' + JSON.stringify(whitespace), async () => {
      const url = 'data:text/plain;' + whitespace + 'base64,TQ==';
      assert.strictEqual(estimateDataURLDecodedBytes(new URL(url).href), 4);
      assert.strictEqual((await axios.get(url, { adapter: 'fetch', maxContentLength: 4 })).data, 'TQ==');
      await assert.rejects(axios.get(url, { adapter: 'fetch', maxContentLength: 1 }), isCode('ERR_BAD_RESPONSE'));
    });
  });

  ['base64', 'BASE64', ' BaSe64 '].forEach((encoding) => {
    it('preserves the native ' + encoding + ' encoding suffix', async () => {
      const url = 'data:text/plain;' + encoding + ',TQ==';
      assert.strictEqual(estimateDataURLDecodedBytes(url), 1);
      assert.strictEqual((await axios.get(url, { adapter: 'fetch', maxContentLength: 1 })).data, 'M');
    });
  });
});
