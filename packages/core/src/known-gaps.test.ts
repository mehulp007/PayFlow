import assert from 'node:assert/strict';
import { describe, test } from 'vitest';
import { calculatePayroll } from './index.js';
import type { EmployeePayrollProfile, PayrollInput } from './types.js';

/**
 * Known gaps in the payroll engine, written as expected failures.
 *
 * Each `test.fails` asserts the behaviour a compliant engine should have. The engine does not do this today,
 * so the assertion fails and the test passes. When someone fixes a gap the test starts to "fail", which is the
 * signal to remove `.fails` and keep it as a normal regression test.
 *
 * The ESI and minimum-wage cases rest on the documented rules. The employer-contribution case rests on one
 * reading of Code on Wages s. 2(y); see the note on that test.
 */
const R = (n: number) => n * 100;

function employee(overrides: Partial<EmployeePayrollProfile> = {}): EmployeePayrollProfile {
  return {
    id: 'E001',
    name: 'Test Employee',
    branch: 'Mumbai',
    state: 'Maharashtra',
    payGroup: 'Monthly',
    joinDate: '2020-01-01',
    dateOfBirth: '1990-01-01',
    gender: 'male',
    bankAccountLast4: null,
    bankReady: true,
    monthlyBasic: R(25000),
    monthlyHra: R(10000),
    monthlySpecial: R(15000),
    taxRegime: 'new',
    declaration: null,
    annualOtherIncome: 0,
    annualPriorEmployerTaxableSalary: 0,
    taxAlreadyDeducted: 0,
    pfMember: true,
    pfOnActualWages: false,
    epsMember: true,
    esiMember: false,
    ...overrides,
  };
}
const input = (overrides: Partial<PayrollInput> = {}): PayrollInput => ({
  employeeId: 'E001',
  variablePay: 0,
  otherDeduction: 0,
  unpaidDays: 0,
  workingDays: 30,
  ...overrides,
});

const april = { year: 2026, month: 4, paymentDate: '2026-04-30' };
const october = { year: 2026, month: 10, paymentDate: '2026-10-31' };

describe('known gap: ESI coverage is a stored flag, not derived from wages', () => {
  // Wages ₹15,000 (basic 10,000 + special 5,000; HRA 4,000 is excluded). Well under the ₹21,000 ceiling.
  const lowPaid = { monthlyBasic: R(10000), monthlyHra: R(4000), monthlySpecial: R(5000) };

  test('today: the engine trusts the flag, so the same pay gives ESI or none depending on a stored boolean', () => {
    const flagged = calculatePayroll(employee({ ...lowPaid, esiMember: true }), input(), april);
    const unflagged = calculatePayroll(employee({ ...lowPaid, esiMember: false }), input(), april);
    assert.ok(flagged.esiEmployer > 0);
    assert.equal(unflagged.esiEmployer, 0);
  });

  test.fails(
    'an employee under the ₹21,000 ceiling at the start of April should be covered whatever the stored flag says',
    () => {
      const line = calculatePayroll(employee({ ...lowPaid, esiMember: false }), input(), april);
      assert.ok(line.esiEmployer > 0, 'covered employee got no ESI because esiMember was false');
    },
  );

  test.fails(
    'a member whose regular wages are above ₹21,000 at the start of October should leave ESI for that period',
    () => {
      // wages 20,000 basic + 10,000 special = 30,000, regular pay, not a one-off bonus
      const highPaid = { monthlyBasic: R(20000), monthlyHra: R(10000), monthlySpecial: R(10000), esiMember: true };
      const line = calculatePayroll(employee(highPaid), input(), october);
      assert.equal(line.esiEmployer, 0, 'stale esiMember flag still charges ESI on wages above the ceiling');
    },
  );
});

describe('known gap: the 50% cap ignores the employer’s own contributions', () => {
  // Interpretation, not settled law: s. 2(y) lists employer PF and gratuity contributions among the excluded
  // heads (clauses (d) and (e)), and the 50% test is against total remuneration. If those contributions are paid
  // on top of the monthly pay, they enlarge the excluded side and push wages up. The engine counts only HRA and
  // variable pay as excluded, so it can understate wages. Have the rule confirmed before relying on this test.
  test.fails('with HRA already at 50% of pay, the employer PF contribution should lift wages above half of pay', () => {
    // basic 20,000 + HRA 20,000: HRA is exactly 50% of the monthly pay, so the engine adds nothing back
    const line = calculatePayroll(
      employee({ monthlyBasic: R(20000), monthlyHra: R(20000), monthlySpecial: 0 }),
      input(),
      october,
    );
    assert.ok(line.pfEmployer + line.epsEmployer > 0, 'employer PF is being paid');
    assert.ok(
      line.statutoryWages > R(20000),
      `wages ${line.statutoryWages / 100} ignore the employer PF of ${(line.pfEmployer + line.epsEmployer) / 100}`,
    );
  });
});

describe('known gap: no minimum-wage check', () => {
  // The exact floor depends on state, zone and skill category, so this test uses a pay no floor could allow.
  test.fails('a full-month pay of ₹1,000 should be flagged as below the minimum wage', () => {
    const line = calculatePayroll(
      employee({ monthlyBasic: R(600), monthlyHra: R(100), monthlySpecial: R(300), pfMember: false }),
      input(),
      october,
    );
    assert.equal(line.gross, R(1000));
    assert.ok(
      line.flags.some(flag => /minimum|floor/i.test(flag.message) || /MINIMUM|FLOOR/.test(flag.code)),
      'no minimum-wage or floor-wage flag was raised',
    );
  });
});
