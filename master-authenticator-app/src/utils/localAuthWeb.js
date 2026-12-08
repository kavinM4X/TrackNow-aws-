import { startRegistration, startAuthentication } from '@simplewebauthn/browser';

export const hasHardwareAsync = async () => {
  return typeof window !== 'undefined' && Boolean(window.PublicKeyCredential);
};

export const isEnrolledAsync = async () => {
  if (typeof window !== 'undefined' && window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable) {
    return window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  }
  return false;
};

// Fail-closed: never bypass biometric/passkey check on web
export const authenticateAsync = async () => {
  return { success: false, error: 'Use WebAuthn passkey authentication on web' };
};

export async function authenticateWithPasskey(apiBase) {
  const optRes = await fetch(`${apiBase}/auth/master-admin/webauthn/auth/options`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  });
  const optData = await optRes.json();
  if (!optRes.ok || !optData.options) {
    throw new Error(optData.message || 'Failed to obtain passkey challenge');
  }

  const assertion = await startAuthentication({ optionsJSON: optData.options });

  const verRes = await fetch(`${apiBase}/auth/master-admin/webauthn/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ response: assertion })
  });
  const verData = await verRes.json();
  if (!verRes.ok || !verData.success) {
    throw new Error(verData.message || 'Passkey verification failed');
  }
  return verData;
}

export async function registerPasskey(apiBase, bearerToken, deviceName = 'Web Passkey') {
  const optRes = await fetch(`${apiBase}/auth/master-admin/webauthn/register/options`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearerToken}`
    }
  });
  const optData = await optRes.json();
  if (!optRes.ok || !optData.options) {
    throw new Error(optData.message || 'Failed to obtain passkey registration options');
  }

  const attestation = await startRegistration({ optionsJSON: optData.options });

  const verRes = await fetch(`${apiBase}/auth/master-admin/webauthn/register/verify`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearerToken}`
    },
    body: JSON.stringify({ response: attestation, deviceName })
  });
  const verData = await verRes.json();
  if (!verRes.ok || !verData.verified) {
    throw new Error(verData.message || 'Passkey registration failed');
  }
  return verData;
}

export default {
  hasHardwareAsync,
  isEnrolledAsync,
  authenticateAsync,
  authenticateWithPasskey,
  registerPasskey
};
