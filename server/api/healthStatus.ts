export function getHealthHttpStatus(firebaseHealth: {
  firestoreConnected: boolean;
}): 200 | 503 {
  return firebaseHealth.firestoreConnected ? 200 : 503;
}
