import {
  createProfileRoutesStore,
  type ProfileRoutesStore,
} from "../routes/profile-routes-store";
import { getPreferencesStorage } from "./preferences-storage";

let store: ProfileRoutesStore | null = null;

export function getProfileRoutesStore(): ProfileRoutesStore {
  store ??= createProfileRoutesStore(getPreferencesStorage());
  return store;
}
