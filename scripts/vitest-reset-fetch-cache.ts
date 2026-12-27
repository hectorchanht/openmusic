// Every test starts with an empty GET memo (fetch-cache.ts is module state and ON by default, so one
// case's stubbed answer would otherwise be served to the next).
import { beforeEach } from 'vitest';
import { clearFetchMemo } from '../src/lib/services/fetch-cache';

beforeEach(() => clearFetchMemo());
