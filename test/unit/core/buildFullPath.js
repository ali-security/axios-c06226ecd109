import assert from 'assert';
import buildFullPath from '../../../lib/core/buildFullPath.js';

describe('core::buildFullPath', function () {
  it('keeps the request on the current origin with a slash-only baseURL when allowAbsoluteUrls is false', function () {
    const origin = 'https://origin.example/app/page';

    [
      '\\\\other.example/users',
      '/\\other.example/users',
      '\t/other.example/users',
      '//other.example/users'
    ].forEach((url) => {
      const fullPath = buildFullPath('/', url, false);

      assert.strictEqual(new URL(fullPath, origin).host, 'origin.example');
    });
  });
});
