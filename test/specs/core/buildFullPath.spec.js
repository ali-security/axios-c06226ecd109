import buildFullPath from '../../../lib/core/buildFullPath';

describe('helpers::buildFullPath', function () {
  it('should combine URLs when the requestedURL is relative', function () {
    expect(buildFullPath('https://api.github.com', '/users')).toBe('https://api.github.com/users');
  });

  it('should not combine the URLs when the requestedURL is absolute', function () {
    expect(buildFullPath('https://api.github.com', 'https://api.example.com/users')).toBe('https://api.example.com/users');
  });

  it('should combine the URLs when the requestedURL is absolute and allowAbsoluteUrls is false', function () {
    expect(buildFullPath('https://api.github.com', 'https://api.example.com/users', false)).toBe('https://api.github.com/https://api.example.com/users');
  });

  it('should not combine the URLs when the requestedURL is absolute, allowAbsoluteUrls is false, and the baseURL is not configured', function () {
    expect(buildFullPath(undefined, 'https://api.example.com/users', false)).toBe('https://api.example.com/users');
  });

  it('should not combine URLs when the baseURL is not configured', function () {
    expect(buildFullPath(undefined, '/users')).toBe('/users');
  });

  it('should combine URLs when the baseURL and requestedURL are relative', function () {
    expect(buildFullPath('/api', '/users')).toBe('/api/users');
  });

  // Resolve a URL against the current page and return its host. Uses an anchor
  // element instead of the URL constructor so it also works in older browsers.
  function resolveHost(url) {
    var anchor = document.createElement('a');
    anchor.setAttribute('href', url);
    anchor.setAttribute('href', anchor.href);
    return anchor.host;
  }

  it('should keep the request on the current origin with a slash-only baseURL when allowAbsoluteUrls is false', function () {
    ['\\\\evil.example/users', '/\\evil.example/users', '\t/evil.example/users', '//evil.example/users'].forEach(function (url) {
      var fullPath = buildFullPath('/', url, false);

      expect(resolveHost(fullPath)).toBe(resolveHost('/'));
    });
  });
});
