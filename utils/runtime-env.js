// utils/runtime-env.js — 起動直後の実行モード決定と環境変数名の点検
//
// - Railway の本番環境（RAILWAY_ENVIRONMENT_NAME === 'production'）では NODE_ENV を production に固定する。
//   Railway 側の変数名に不可視の文字が混入して NODE_ENV が効かなかった事故があったため、変数に頼らない。
// - 変数名に英数字と _ 以外（タブ・空白など）が入っていたら起動ログに出す。値は出さない。
'use strict';

function findMalformedEnvKeys(env = process.env) {
  return Object.keys(env).filter((k) => !/^[A-Za-z0-9_.-]+$/.test(k));
}

function applyRuntimeEnv(env = process.env, logger = console) {
  if (env.RAILWAY_ENVIRONMENT_NAME === 'production' && env.NODE_ENV !== 'production') {
    env.NODE_ENV = 'production';
    logger.warn('[runtime-env] Railway production なので NODE_ENV=production に固定しました');
  }
  const bad = findMalformedEnvKeys(env);
  if (bad.length) {
    logger.error('[SECURITY] 変数名に不正な文字が入っている環境変数があります（その設定は効いていません）: '
      + bad.map((k) => JSON.stringify(k)).join(', '));
  }
  return { nodeEnv: env.NODE_ENV, malformedKeys: bad };
}

module.exports = { applyRuntimeEnv, findMalformedEnvKeys };
