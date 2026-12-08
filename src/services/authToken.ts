import type { User as FirebaseUser } from 'firebase/auth';

type AuthTokenUser = Pick<FirebaseUser, 'emailVerified' | 'getIdToken' | 'reload'>;

/** Reloads account state, then refreshes the JWT so verification claims are current. */
export async function reloadAndRefreshAuthToken(user: AuthTokenUser): Promise<string> {
  await user.reload();
  return user.getIdToken(user.emailVerified);
}

/** Verified accounts need a fresh token before rules evaluate email_verified. */
export function getAuthTokenForCurrentClaims(
  user: Pick<FirebaseUser, 'emailVerified' | 'getIdToken'>
): Promise<string> {
  return user.getIdToken(user.emailVerified);
}
