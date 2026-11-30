import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

/** Write bytes to the app cache and open the phone's share sheet. Returns false when sharing is not available. */
export async function shareBytes(name: string, bytes: Uint8Array, mimeType: string): Promise<boolean> {
  const file = new File(Paths.cache, name.replace(/[^A-Za-z0-9._-]/g, '_'));
  if (file.exists) file.delete();
  file.create();
  file.write(bytes);
  if (!(await Sharing.isAvailableAsync())) return false;
  await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: name });
  return true;
}
