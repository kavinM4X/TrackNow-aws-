import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

const SECRET_KEY = 'tracknow_master_auth_secret';
const DEVICE_ID_KEY = 'tracknow_master_auth_device_id';

export async function getEnrolledSecret() {
  if (Platform.OS === 'web') return null;
  return SecureStore.getItemAsync(SECRET_KEY);
}

export async function getEnrolledDeviceId() {
  if (Platform.OS === 'web') return null;
  return SecureStore.getItemAsync(DEVICE_ID_KEY);
}

export async function saveEnrolledCredentials(deviceId, secret) {
  if (Platform.OS === 'web') {
    throw new Error('TOTP secrets cannot be stored in browser storage');
  }
  const opts = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
  await SecureStore.setItemAsync(DEVICE_ID_KEY, String(deviceId), opts);
  await SecureStore.setItemAsync(SECRET_KEY, String(secret), opts);
}

export async function clearEnrolledCredentials() {
  if (Platform.OS === 'web') return;
  await SecureStore.deleteItemAsync(DEVICE_ID_KEY);
  await SecureStore.deleteItemAsync(SECRET_KEY);
}
