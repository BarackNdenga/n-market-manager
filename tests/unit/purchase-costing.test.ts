import { describe, expect, it } from "vitest";
import { allocateMoneyByWeights, allocateReceiptShare } from "@/lib/purchase-costing";

describe("Allocation des frais annexes d'achat", () => {
  it("conserve le total exact et répartit les frais au prorata de la valeur", () => {
    const shares = allocateMoneyByWeights(20, [10 * 50, 20 * 5]);
    expect(shares).toEqual([16.67, 3.33]);
    expect(shares.reduce((sum, value) => sum + value, 0)).toBe(20);
  });

  it("répartit uniformément en quantité lorsque toutes les lignes valent zéro", () => {
    expect(allocateMoneyByWeights(0.01, [0, 0])).toEqual([0.01, 0]);
  });

  it("alloue le frais sur plusieurs réceptions sans perdre les centimes", () => {
    const fee = allocateMoneyByWeights(20, [500])[0];
    const first = allocateReceiptShare({ lineTotalCost: fee, alreadyAllocated: 0, orderedQty: 10, receivedBefore: 0, receivingQty: 3 });
    const second = allocateReceiptShare({ lineTotalCost: fee, alreadyAllocated: first, orderedQty: 10, receivedBefore: 3, receivingQty: 4 });
    const final = allocateReceiptShare({ lineTotalCost: fee, alreadyAllocated: first + second, orderedQty: 10, receivedBefore: 7, receivingQty: 3 });
    expect([first, second, final]).toEqual([6, 8, 6]);
    expect(first + second + final).toBe(20);
  });

  it("refuse des quantités supérieures à la commande", () => {
    expect(() => allocateReceiptShare({ lineTotalCost: 20, alreadyAllocated: 0, orderedQty: 10, receivedBefore: 8, receivingQty: 3 })).toThrow(/invalides/);
  });
});
