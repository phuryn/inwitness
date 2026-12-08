import { randomBytes } from "node:crypto";

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function generateAgreementReference() {
  const bytes = randomBytes(8);
  const code = Array.from(bytes, (byte) => alphabet[byte & 31]).join("");
  return `AGR-${code.slice(0, 4)}-${code.slice(4)}`;
}

export async function createWithAgreementReference<T extends {
  error: { code?: string; message: string } | null;
}>(create: (reference: string) => PromiseLike<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const result = await create(generateAgreementReference());
    if (attempt === 8 || result.error?.code !== "23505" ||
        !result.error.message.includes('"agreements_reference_idx"')) return result;
  }
}
