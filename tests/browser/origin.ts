/**
 * The loopback address of the shared test server. `PFS_TEST_PORT` moves it; the default port is not 4173, which
 * `npm run serve` and `vite preview` use.
 */
export const port = Number(process.env.PFS_TEST_PORT ?? 41730);
export const origin = `http://127.0.0.1:${port}/`;
