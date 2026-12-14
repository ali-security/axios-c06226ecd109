import assert from 'assert';
import combineURLs from '../../../lib/helpers/combineURLs.js';

describe('helpers::combineURLs', function () {
  it('should combine URLs', function () {
    assert.strictEqual(combineURLs('https://api.github.com', '/users'), 'https://api.github.com/users');
  });

  it('should not insert slash when relative url missing/empty', function () {
    assert.strictEqual(combineURLs('https://api.github.com/users', ''), 'https://api.github.com/users');
  });

  describe('slash-only base URL', function () {
    const origin = 'https://origin.example/app/page';
    const resolveHost = (url) => new URL(url, origin).host;

    it('should keep the result on the current origin', function () {
      const bases = ['/', '//', '///'];
      const relativeURLs = [
        'users',
        '/users',
        '//other.example/users',
        '\\\\other.example/users',
        '/\\other.example/users',
        '\\/other.example/users',
        '\t/other.example/users',
        '/\t/other.example/users',
        '\n//other.example/users',
        '\r\n/other.example/users'
      ];

      bases.forEach((base) => {
        relativeURLs.forEach((relativeURL) => {
          const combined = combineURLs(base, relativeURL);

          assert.strictEqual(resolveHost(combined), 'origin.example');
          assert.strictEqual(combined.charAt(0), '/');
          assert.notStrictEqual(combined.charAt(1), '/');
        });
      });
    });

    it('should combine with a relative URL as a root path', function () {
      assert.strictEqual(combineURLs('/', 'users'), '/users');
      assert.strictEqual(combineURLs('/', '/users'), '/users');
      assert.strictEqual(combineURLs('//', '//users'), '/users');
      assert.strictEqual(combineURLs('/', '\\\\other.example/users'), '/other.example/users');
      assert.strictEqual(combineURLs('/', '\t/other.example/users'), '/other.example/users');
    });

    it('should leave relative URLs untouched for a base URL with a path', function () {
      assert.strictEqual(combineURLs('/api', '\\users'), '/api/\\users');
      assert.strictEqual(combineURLs('https://api.github.com/', '\t/users'), 'https://api.github.com/\t/users');
    });
  });
});
