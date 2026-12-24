import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from "firebase/firestore";
import { getStorage } from "firebase/storage";

// Signing in without a pop-up (the fallback in Login.jsx) only works when Google's
// sign-in pages come from the app's own address: browsers no longer let a page read
// a sign-in kept by another site. vercel.json passes /__/ through to Firebase.
//
// Every host listed here needs https://<host>/__/auth/handler as an authorised
// redirect URI on the Google OAuth client, or Google refuses every sign-in from it.
// Localhost and preview deploys aren't registered, so they keep Firebase's address.
const SAME_ORIGIN_AUTH_HOSTS = ["signal-app-zeta.vercel.app"];
const appHost = typeof window === "undefined" ? "" : window.location.host;
export const canSignInByRedirect = SAME_ORIGIN_AUTH_HOSTS.includes(appHost);

const firebaseConfig = {
  apiKey: "AIzaSyD3O1zaa02Gd9ztpEQ05jsaPLZQKQHXtc4",
  authDomain: canSignInByRedirect ? appHost : "signal-54014.firebaseapp.com",
  projectId: "signal-54014",
  storageBucket: "signal-54014.firebasestorage.app",
  messagingSenderId: "1008047994395",
  appId: "1:1008047994395:web:6c2115cd01cd57c1632abe",
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Use long polling to avoid WebSocket/fetch interception issues from browser extensions
export const db = initializeFirestore(app, {
  experimentalForceLongPolling: true,
});

export const storage = getStorage(app);
export default app;
