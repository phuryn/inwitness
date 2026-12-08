"use client";

import {
  createContext,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { MemberCapabilities } from "@/lib/auth/permissions";
import type {
  AgreementsRepository,
  InwitnessDataStore,
  MemberRepository,
  SigningRepository,
} from "./interfaces";
import { createEmptyDataStore } from "./real/store";

const DataStoreContext = createContext<InwitnessDataStore | null>(null);

const NO_CAPABILITIES: MemberCapabilities = {
  "agreements:read": false,
  "agreements:read_all": false,
  "agreements:write": false,
  "agreements:send": false,
  "agreements:take_over": false,
  "documents:read": false,
  "documents:write": false,
  "organization:manage": false,
};

const ALL_CAPABILITIES: MemberCapabilities = {
  "agreements:read": true,
  "agreements:read_all": false,
  "agreements:write": true,
  "agreements:send": true,
  "agreements:take_over": false,
  "documents:read": true,
  "documents:write": true,
  "organization:manage": true,
};

const CapabilitiesContext = createContext<MemberCapabilities | null>(null);

let singletonEmptyStore: InwitnessDataStore | null = null;

function getDefaultDataStore(): InwitnessDataStore {
  if (!singletonEmptyStore) {
    singletonEmptyStore = createEmptyDataStore();
  }
  return singletonEmptyStore;
}

export interface DataProviderProps {
  children: ReactNode;
  store?: InwitnessDataStore;
  capabilities?: MemberCapabilities;
}

export function DataProvider({
  children,
  store,
  capabilities,
}: DataProviderProps) {
  const activeStore = useMemo(() => store ?? getDefaultDataStore(), [store]);
  const activeCapabilities = useMemo(() => {
    if (capabilities) return capabilities;
    return activeStore.isSampleData ? ALL_CAPABILITIES : NO_CAPABILITIES;
  }, [capabilities, activeStore.isSampleData]);

  return (
    <DataStoreContext.Provider value={activeStore}>
      <CapabilitiesContext.Provider value={activeCapabilities}>
        {children}
      </CapabilitiesContext.Provider>
    </DataStoreContext.Provider>
  );
}

export function useDataStore(): InwitnessDataStore {
  const ctx = useContext(DataStoreContext);
  if (!ctx) {
    return getDefaultDataStore();
  }
  return ctx;
}

export function useMemberCapabilities(): MemberCapabilities {
  const ctx = useContext(CapabilitiesContext);
  return ctx ?? NO_CAPABILITIES;
}

export function useDataStoreVersion(): number {
  const store = useDataStore();
  return useSyncExternalStore(
    store.subscribe,
    () => store.getVersion(),
    () => 0
  );
}

export function useMemberRepository(): MemberRepository {
  return useDataStore().member;
}

export function useAgreementsRepository(): AgreementsRepository {
  return useDataStore().agreements;
}

export function useSigningRepository(): SigningRepository {
  return useDataStore().signing;
}
