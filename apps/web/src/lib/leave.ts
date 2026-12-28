import { clearShelf } from '../reader/shelf';
import { forgetOffline } from './offline';

/** Leaves for another page with nothing of this reader left on this device. */
export async function leave(to: string) {
  clearShelf();
  await forgetOffline();
  location.replace(to);
}
