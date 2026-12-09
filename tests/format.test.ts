import { describe, expect, it } from "vitest";
import { Decimal128, Long, ObjectId } from "mongodb";
import { formatValue } from "@/lib/format";

describe("formatValue", () => {
  it("prints mongosh-style values", () => {
    const id = new ObjectId("507f1f77bcf86cd799439011");
    expect(formatValue({ _id: id, n: Long.fromNumber(5), d: new Date(0), p: Decimal128.fromString("1.5") })).toBe(
      "{\n  _id: ObjectId('507f1f77bcf86cd799439011'),\n  n: Long('5'),\n  d: ISODate('1970-01-01T00:00:00.000Z'),\n  p: Decimal128('1.5')\n}",
    );
    expect(formatValue({ a: 1, "b-c": "x" })).toBe("{ a: 1, 'b-c': 'x' }");
    expect(formatValue([])).toBe("[]");
  });
});
