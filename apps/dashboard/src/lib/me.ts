import { createContext, useContext } from 'react';
import type { Me } from './api';

/** Who is signed in. Null until the server has answered. */
export const MeContext = createContext<Me | null>(null);
export const useMe = (): Me | null => useContext(MeContext);
/** The server enforces this too; here it only decides which buttons to offer. */
export const canManageKeys = (me: Me | null): boolean => me !== null && !me.demo && me.role !== 'MEMBER';
