// public/js/passkey.js
// 🔐 パスキー（顔認証・指紋でログイン）のブラウザ側（ADR 062）。ログイン画面と HFS 本体の両方で読む。
//   HfsPasskey.supported()        … この端末・ブラウザでパスキーが使えるか
//   HfsPasskey.platformAvailable() … 顔認証・指紋など端末の本人確認があるか（登録のおすすめを出すかの判断）
//   HfsPasskey.login(next)        … パスキーでログイン → { ok, next } / 例外
//   HfsPasskey.register(name)     … ログイン中の人がこの端末を登録 → { ok, item } / 例外
(function () {
  const b64uToBuf = (s) => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer; };
  const bufToB64u = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  async function post(url, body) {
    const res = await fetch(url, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || 'うまくいきませんでした（' + res.status + '）'); e.status = res.status; e.code = data.code; e.data = data; throw e; }
    return data;
  }
  // 端末の画面を閉じた・時間切れなどは「キャンセル」として静かに扱う
  const cancelled = (e) => e && (e.name === 'NotAllowedError' || e.name === 'AbortError');
  function wrap(e) { if (cancelled(e)) { const x = new Error('キャンセルしました'); x.cancelled = true; return x; } return e; }

  const supported = () => !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.get);
  async function platformAvailable() {
    try { return supported() && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch (_) { return false; }
  }

  async function login(next) {
    const o = await post('/auth/passkey/login/options');
    let cred;
    try {
      cred = await navigator.credentials.get({ publicKey: {
        challenge: b64uToBuf(o.challenge), rpId: o.rpId, timeout: o.timeout, userVerification: o.userVerification || 'required',
        allowCredentials: (o.allowCredentials || []).map((c) => ({ type: 'public-key', id: b64uToBuf(c.id), transports: c.transports })),
      } });
    } catch (e) { throw wrap(e); }
    if (!cred) { const x = new Error('キャンセルしました'); x.cancelled = true; throw x; }
    const r = cred.response;
    return post('/auth/passkey/login/verify', { next, response: {
      id: cred.id, rawId: bufToB64u(cred.rawId), type: cred.type, clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
      authenticatorAttachment: cred.authenticatorAttachment || undefined,
      response: { clientDataJSON: bufToB64u(r.clientDataJSON), authenticatorData: bufToB64u(r.authenticatorData), signature: bufToB64u(r.signature), userHandle: r.userHandle ? bufToB64u(r.userHandle) : undefined },
    } });
  }

  async function register(name) {
    const o = await post('/api/haruka/passkeys/register/options');
    let cred;
    try {
      cred = await navigator.credentials.create({ publicKey: {
        challenge: b64uToBuf(o.challenge), rp: o.rp, timeout: o.timeout, attestation: o.attestation || 'none',
        user: { id: b64uToBuf(o.user.id), name: o.user.name, displayName: o.user.displayName },
        pubKeyCredParams: o.pubKeyCredParams, authenticatorSelection: o.authenticatorSelection, extensions: o.extensions,
        excludeCredentials: (o.excludeCredentials || []).map((c) => ({ type: 'public-key', id: b64uToBuf(c.id), transports: c.transports })),
      } });
    } catch (e) {
      if (e && e.name === 'InvalidStateError') throw new Error('この端末のパスキーはもう登録されています');
      throw wrap(e);
    }
    const r = cred.response;
    return post('/api/haruka/passkeys/register/verify', { name, response: {
      id: cred.id, rawId: bufToB64u(cred.rawId), type: cred.type, clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
      authenticatorAttachment: cred.authenticatorAttachment || undefined,
      response: { clientDataJSON: bufToB64u(r.clientDataJSON), attestationObject: bufToB64u(r.attestationObject), transports: r.getTransports ? r.getTransports() : [] },
    } });
  }

  window.HfsPasskey = { supported, platformAvailable, login, register };
})();
