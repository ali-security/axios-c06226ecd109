import { execFile } from 'child_process';

export function runModuleInChildProcess(source, options) {
  return new Promise(function (resolve, reject) {
    execFile(
      process.execPath,
      ['--input-type=module', '-e', source],
      Object.assign(
        {
          timeout: 3000,
          killSignal: 'SIGKILL',
          // Older Node.js releases print an ESM loader warning on stderr.
          env: Object.assign({}, process.env, { NODE_NO_WARNINGS: '1' })
        },
        options
      ),
      function (error, stdout, stderr) {
        if (error) {
          error.stdout = stdout;
          error.stderr = stderr;
          return reject(error);
        }
        resolve(stdout);
      }
    );
  });
}
