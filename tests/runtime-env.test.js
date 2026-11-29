const { applyRuntimeEnv, findMalformedEnvKeys } = require('../utils/runtime-env');

const quiet = { warn: jest.fn(), error: jest.fn() };

describe('applyRuntimeEnv', () => {
  test('Railway 本番では NODE_ENV を production にする', () => {
    const env = { RAILWAY_ENVIRONMENT_NAME: 'production' };
    expect(applyRuntimeEnv(env, quiet).nodeEnv).toBe('production');
    expect(env.NODE_ENV).toBe('production');
  });
  test('手元（Railway でない）では変えない', () => {
    const env = { NODE_ENV: 'development' };
    applyRuntimeEnv(env, quiet);
    expect(env.NODE_ENV).toBe('development');
  });
  test('Railway の本番以外の環境では変えない', () => {
    const env = { RAILWAY_ENVIRONMENT_NAME: 'staging' };
    applyRuntimeEnv(env, quiet);
    expect(env.NODE_ENV).toBeUndefined();
  });
  test('タブ入りの変数名を見つけて値は出さない', () => {
    const logger = { warn: jest.fn(), error: jest.fn() };
    const env = { 'NODE_ENV\t': 'production', 'APP_URL\t': 'https://secret.example', OK_KEY: 'x' };
    const r = applyRuntimeEnv(env, logger);
    expect(r.malformedKeys).toEqual(['NODE_ENV\t', 'APP_URL\t']);
    const msg = logger.error.mock.calls[0][0];
    expect(msg).toContain('"NODE_ENV\\t"');
    expect(msg).not.toContain('secret.example');
  });
  test('正常な変数名は拾わない', () => {
    expect(findMalformedEnvKeys({ A_B: '1', npm_config_cache: '2', 'npm_package_name': '3' })).toEqual([]);
  });
});
