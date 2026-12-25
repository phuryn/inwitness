import { z } from "zod";

export function postmarkFromAddress(value: string) {
  if (/[\p{Cc}\u2028\u2029]/u.test(value)) return undefined;
  const named = /^([^<>@,;"]+) <([^<>]+)>$/u.exec(value);
  return z.email().safeParse(named?.[1].trim() ? named[2] : value).data;
}
