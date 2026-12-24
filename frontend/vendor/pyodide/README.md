# Pyodide wheels

The wheels under `0.27.7/` are unmodified files from the official [Pyodide 0.27.7 release](https://github.com/pyodide/pyodide/releases/tag/0.27.7). Each wheel includes its upstream license notices in its `.dist-info` directory.

`src/sandbox/pythonPackages.ts` selects the packages and their locked dependencies from the matching npm runtime. Vite verifies each wheel against the upstream SHA-256 before serving or copying it. The browser also verifies the wheel bytes before starting the worker. Update the runtime pin, package pins, and vendored wheels together.
