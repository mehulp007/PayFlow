import assert from 'node:assert/strict';
import { describe, test } from 'vitest';
import {
  calculateEpf,
  calculateEsi,
  calculatePayroll,
  esiContributionPeriod,
  esiCoveredForPeriod,
  statutoryWages,
} from './index.js';
import type { EmployeePayrollProfile, PayrollInput } from './types.js';

/** Edge cases for Code on Wages, 2019 wages, EPF and ESI. Amounts are written in rupees and held as paise. */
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
const october = { year: 2026, month: 10, paymentDate: '2026-10-31' };

describe('the 50% exclusion cap on wages', () => {
  test('exactly 50% excluded: nothing is added back', () => {
    assert.equal(statutoryWages({ basic: R(50000), hra: R(50000), special: 0, variablePay: 0 }), R(50000));
  });

  test('one rupee over 50% excluded: the excess rupee is added back, so wages are still half of pay', () => {
    assert.equal(statutoryWages({ basic: R(49999), hra: R(50001), special: 0, variablePay: 0 }), R(50000));
  });

  test('variable pay is an excluded head and counts towards the cap with HRA', () => {
    // total 70,000; excluded 40,000; cap 35,000; add back 5,000 on top of 30,000 basic
    assert.equal(statutoryWages({ basic: R(30000), hra: 0, special: 0, variablePay: R(40000) }), R(35000));
    // HRA 10,000 + bonus 30,000 on basic 30,000: excluded 40,000 of 70,000
    assert.equal(statutoryWages({ basic: R(30000), hra: R(10000), special: 0, variablePay: R(30000) }), R(35000));
  });

  test('a bonus month on a normal salary pushes wages up through the cap', () => {
    // 25,000 + 10,000 + 15,000 + 60,000 bonus = 110,000; excluded 70,000; wages 55,000
    assert.equal(
      statutoryWages({ basic: R(25000), hra: R(10000), special: R(15000), variablePay: R(60000) }),
      R(55000),
    );
    const line = calculatePayroll(employee(), input({ variablePay: R(60000) }), october);
    assert.equal(line.statutoryWages, R(55000));
    assert.ok(line.ruleNotes.some(note => note.includes('exceed 50%')));
  });

  test('zero pay gives zero wages', () => {
    assert.equal(statutoryWages({ basic: 0, hra: 0, special: 0, variablePay: 0 }), 0);
  });

  test('wages are never below half of pay, never above total pay, and never below basic plus special', () => {
    const steps = [0, R(1), R(999), R(10000), R(33333), R(100000)];
    for (const basic of steps)
      for (const hra of steps)
        for (const special of steps)
          for (const variablePay of steps) {
            const total = basic + hra + special + variablePay;
            const wages = statutoryWages({ basic, hra, special, variablePay });
            assert.ok(wages >= total / 2 - 1, `wages ${wages} below 50% of ${total}`);
            assert.ok(wages <= total, `wages ${wages} above total ${total}`);
            assert.ok(wages >= basic + special, `wages ${wages} below basic + special`);
          }
  });
});

describe('loss of pay', () => {
  test('10 unpaid days of 30 pro-rate every component and wages follow the reduced pay', () => {
    const line = calculatePayroll(employee(), input({ unpaidDays: 10 }), october);
    assert.equal(line.paidDays, 20);
    assert.equal(line.basic, R(16667));
    assert.equal(line.hra, R(6667));
    assert.equal(line.special, R(10000));
    assert.equal(line.gross, R(33334));
    assert.equal(line.lossOfPay, R(50000) - R(33334));
    assert.equal(line.statutoryWages, R(26667)); // basic + special; HRA 6,667 is well under the cap
  });

  test('a fully unpaid month produces no wages, no PF and no ESI', () => {
    const line = calculatePayroll(employee({ esiMember: true }), input({ unpaidDays: 30 }), october);
    assert.equal(line.gross, 0);
    assert.equal(line.statutoryWages, 0);
    assert.equal(line.pfEmployee, 0);
    assert.equal(line.esiEmployee, 0);
    assert.equal(line.esiEmployer, 0);
  });

  test('attendance that cannot be right is rejected', () => {
    assert.throws(() => calculatePayroll(employee(), input({ unpaidDays: 31 }), october));
    assert.throws(() => calculatePayroll(employee(), input({ unpaidDays: -1 }), october));
    assert.throws(() => calculatePayroll(employee(), input({ workingDays: 0 }), october));
  });
});

describe('EPF around the wage ceiling', () => {
  const epf = (wages: number, extra: Partial<Parameters<typeof calculateEpf>[0]> = {}) =>
    calculateEpf({
      wages,
      year: 2026,
      month: 10,
      dateOfBirth: '1990-01-01',
      member: true,
      epsMember: true,
      onActualWages: false,
      ...extra,
    });

  test('wages exactly at the ₹25,000 ceiling from October 2026', () => {
    const result = epf(R(25000));
    assert.equal(result.pfWages, R(25000));
    assert.equal(result.employee, R(3000));
    assert.equal(result.edli, R(125));
    assert.equal(result.adminCharges, R(125));
  });

  test('wages above the ceiling are capped for PF, EPS and EDLI unless the member contributes on actual wages', () => {
    const capped = epf(R(40000));
    assert.equal(capped.pfWages, R(25000));
    assert.equal(capped.epsWages, R(25000));
    assert.equal(capped.edliWages, R(25000));
    const actual = epf(R(40000), { onActualWages: true });
    assert.equal(actual.pfWages, R(40000));
    assert.equal(actual.employee, R(4800));
    assert.equal(actual.epsWages, R(25000)); // the pension share stays within the ceiling
    assert.equal(actual.edliWages, R(25000));
  });

  test('the employer EPF share is the 12% less EPS, so the two always add up', () => {
    for (const wages of [R(9000), R(14999), R(15000), R(24999), R(25000), R(60000)]) {
      const result = epf(wages);
      assert.equal(result.employerEpf + result.employerEps, Math.round((result.pfWages * 0.12) / 100) * 100);
    }
  });

  test('September 2026 is split by days: 1–16 Sep on ₹15,000 and 17–30 Sep on ₹25,000', () => {
    const result = epf(R(40000), { month: 9 });
    // 16/30 of 15,000 = 8,000 plus 14/30 of 25,000 = 11,666.67
    assert.equal(result.pfWages, R(19667));
    assert.equal(result.employee, R(2360));
  });

  test('August 2026 still uses ₹15,000 and the 17 September change does not leak backwards', () => {
    const result = epf(R(40000), { month: 8 });
    assert.equal(result.pfWages, R(15000));
    assert.equal(result.employee, R(1800));
  });

  test('a member who turns 58 mid-month stops EPS from that day and the employer EPF share rises', () => {
    // born 16 Oct 1968: 58th birthday on 16 Oct 2026, so EPS covers 1–15 Oct (15 of 31 days)
    const result = epf(R(25000), { dateOfBirth: '1968-10-16' });
    assert.ok(result.epsWages > 0 && result.epsWages < R(25000));
    assert.equal(result.epsWages, R(12097)); // 25,000 × 15/31 = 12,096.77
    const afterwards = epf(R(25000), { dateOfBirth: '1960-01-01' });
    assert.equal(afterwards.epsWages, 0);
    assert.equal(afterwards.employerEps, 0);
    assert.equal(afterwards.employerEpf, R(3000));
  });

  test('non-members and zero wages contribute nothing', () => {
    assert.equal(epf(R(40000), { member: false }).employee, 0);
    assert.equal(epf(0).employee, 0);
  });
});

describe('ESI around the ₹21,000 ceiling', () => {
  test('coverage is decided at the ceiling: ₹21,000 is covered and one paisa over is not', () => {
    assert.equal(esiCoveredForPeriod(R(21000)), true);
    assert.equal(esiCoveredForPeriod(R(21000) + 1), false);
  });

  test('contribution periods run April–September and October–March', () => {
    assert.equal(esiContributionPeriod(4), 'Apr–Sep');
    assert.equal(esiContributionPeriod(9), 'Apr–Sep');
    assert.equal(esiContributionPeriod(10), 'Oct–Mar');
    assert.equal(esiContributionPeriod(3), 'Oct–Mar');
  });

  test('wages exactly at the ceiling: each share is rounded up to the next rupee', () => {
    const result = calculateEsi({ wages: R(21000), covered: true, paidDays: 30 });
    assert.equal(result.employee, R(158)); // 157.50
    assert.equal(result.employer, R(683)); // 682.50
    assert.equal(result.continuedAboveCeiling, false);
  });

  test('a member whose wages rise above the ceiling keeps contributing on actual wages until the period ends', () => {
    const result = calculateEsi({ wages: R(23000), covered: true, paidDays: 30 });
    assert.equal(result.wages, R(23000));
    assert.equal(result.employee, R(173)); // 172.50
    assert.equal(result.employer, R(748)); // 747.50
    assert.equal(result.continuedAboveCeiling, true);
  });

  test('average daily wage up to ₹176 pays no employee share but the employer still pays', () => {
    const lowest = calculateEsi({ wages: R(5280), covered: true, paidDays: 30 }); // exactly 176 a day
    assert.equal(lowest.employee, 0);
    assert.equal(lowest.employer, R(172)); // 171.60 rounded up
    const justAbove = calculateEsi({ wages: R(5310), covered: true, paidDays: 30 }); // 177 a day
    assert.equal(justAbove.employee, R(40)); // 39.825 rounded up
  });

  test('not covered or no wages means no contribution', () => {
    assert.equal(calculateEsi({ wages: R(15000), covered: false, paidDays: 30 }).employer, 0);
    assert.equal(calculateEsi({ wages: 0, covered: true, paidDays: 30 }).employer, 0);
  });

  test('ESI runs on statutory wages, not gross: HRA is left out of the ESI base', () => {
    const line = calculatePayroll(
      employee({ monthlyBasic: R(12000), monthlyHra: R(5000), monthlySpecial: R(3000), esiMember: true }),
      input(),
      october,
    );
    assert.equal(line.gross, R(20000));
    assert.equal(line.esiWages, R(15000));
    assert.equal(line.esiEmployee, R(113)); // 112.50
    assert.equal(line.esiEmployer, R(488)); // 487.50
  });

  test('a bonus that lifts wages above ₹21,000 raises a warning for a covered member', () => {
    const line = calculatePayroll(
      employee({ monthlyBasic: R(12000), monthlyHra: R(5000), monthlySpecial: R(3000), esiMember: true }),
      input({ variablePay: R(30000) }),
      october,
    );
    // 15,000 wages + 5,000 HRA + 30,000 bonus = 50,000; excluded 35,000 against a 25,000 cap, so 10,000 is added back
    assert.equal(line.esiWages, R(25000));
    assert.ok(line.flags.some(flag => flag.code === 'ESI_ABOVE_CEILING'));
  });
});

describe('deductions and employment events', () => {
  test('deductions above 50% of wages raise the Code on Wages s. 18 warning', () => {
    const calm = calculatePayroll(employee(), input(), october);
    assert.equal(
      calm.flags.some(flag => flag.code === 'DEDUCTIONS_OVER_HALF'),
      false,
    );
    const heavy = calculatePayroll(employee(), input({ otherDeduction: R(30000) }), october);
    assert.ok(heavy.flags.some(flag => flag.code === 'DEDUCTIONS_OVER_HALF'));
  });

  test('deductions larger than gross pay block the line with a negative net', () => {
    const line = calculatePayroll(employee(), input({ otherDeduction: R(60000) }), october);
    assert.ok(line.net < 0);
    assert.ok(line.flags.some(flag => flag.code === 'NEGATIVE_NET' && flag.severity === 'blocking'));
  });

  test('net pay always equals gross less deductions, and employer cost adds the employer contributions', () => {
    const line = calculatePayroll(employee({ esiMember: false }), input({ variablePay: R(5000) }), october);
    assert.equal(line.net, line.gross - line.deductions);
    assert.equal(
      line.employerCost,
      line.gross +
        line.pfEmployer +
        line.epsEmployer +
        line.edliEmployer +
        line.epfAdminCharges +
        line.esiEmployer +
        line.labourWelfareFundEmployer,
    );
  });

  test('a leaver in their exit month gets the two-working-day settlement warning (s. 17(2))', () => {
    const line = calculatePayroll(employee({ exitDate: '2026-10-15' }), input(), october);
    assert.ok(line.flags.some(flag => flag.code === 'FINAL_SETTLEMENT'));
    const other = calculatePayroll(employee({ exitDate: '2026-11-15' }), input(), october);
    assert.equal(
      other.flags.some(flag => flag.code === 'FINAL_SETTLEMENT'),
      false,
    );
  });

  test('periods outside the reviewed tax year are flagged for rule review', () => {
    const line = calculatePayroll(employee(), input(), { year: 2027, month: 5, paymentDate: '2027-05-31' });
    assert.ok(line.flags.some(flag => flag.code === 'RULES_NOT_REVIEWED'));
  });

  test('a state without a reviewed rule blocks the line instead of guessing', () => {
    const line = calculatePayroll(employee({ state: 'Gujarat' }), input(), october);
    assert.ok(line.flags.some(flag => flag.code === 'PT_RULE_MISSING' && flag.severity === 'blocking'));
  });
});
