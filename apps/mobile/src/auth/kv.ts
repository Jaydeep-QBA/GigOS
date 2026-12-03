import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import type { KeyValueStore } from './session';

/** Secure storage on a phone. In a browser (the local preview) SecureStore does not exist, so browser storage stands in. */
export const kv: KeyValueStore =
  Platform.OS === 'web'
    ? {
        get: async (k) => globalThis.localStorage?.getItem(k) ?? null,
        set: async (k, v) => { globalThis.localStorage?.setItem(k, v); },
        remove: async (k) => { globalThis.localStorage?.removeItem(k); },
      }
    : {
        get: (k) => SecureStore.getItemAsync(k),
        set: (k, v) => SecureStore.setItemAsync(k, v),
        remove: (k) => SecureStore.deleteItemAsync(k),
      };
