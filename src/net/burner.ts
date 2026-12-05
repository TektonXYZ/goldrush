// Guest wallets are not part of this repo. This placeholder keeps the game building;
// with it, guest sign-in is simply unavailable.
export interface GuestWallet {
  address: string;
  secretKey: Uint8Array;
}

const missing = () => new Error("Guest wallets are not included in this repo.");

export function loadGuestWallet(): GuestWallet | null {
  return null;
}

export function createGuestWallet(): { wallet: GuestWallet; secret: string } {
  throw missing();
}

export function restoreGuestWallet(_text: string): GuestWallet {
  throw missing();
}

export function signWithGuest(_w: GuestWallet, _text: string): string {
  throw missing();
}

export function forgetGuestWallet() {}
