import { z } from "zod";

export function boundedRecord<K extends z.ZodString, V extends z.ZodType>(key: K, value: V, maxProperties: number) {
  return z.preprocess((input, context) => {
    if (input && typeof input === "object" && Object.keys(input).length > maxProperties) {
      context.addIssue({ code: "custom", message: `Supply at most ${maxProperties} entries.` });
      return z.NEVER;
    }
    return input;
  }, z.record(key, value)).meta({ maxProperties });
}
