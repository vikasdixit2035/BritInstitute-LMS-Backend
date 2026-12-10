import { Batch } from '../models/Batch.model';
import { BatchEnrollment } from '../models/BatchEnrollment.model';
import { User } from '../models/User.model';

export async function loadStudentBatches(ids: string[]) {
  const [current, enrollments] = await Promise.all([
    Batch.find({ students: { $in: ids }, isActive: true }).select('name students startDate').sort({ startDate: -1, _id: 1 }).lean(),
    BatchEnrollment.find({ student: { $in: ids } }).sort({ joinedAt: -1, leftAt: -1, _id: -1 }).lean(),
  ]);
  const [historical, actors] = await Promise.all([
    Batch.find({ _id: { $in: enrollments.map(row => row.batch) } }).select('name').lean(),
    User.find({ _id: { $in: enrollments.flatMap(row => row.transferFrom && row.addedBy ? [row.addedBy] : []) } })
      .select('name').lean(),
  ]);
  const names = new Map(historical.map(batch => [String(batch._id), batch.name]));
  const actorNames = new Map(actors.map(actor => [String(actor._id), actor.name]));
  const currentByStudent = new Map<string, { id: string; name: string }[]>();
  const periodsByStudent = new Map<string, typeof enrollments>();
  const requested = new Set(ids);
  for (const batch of current) {
    for (const student of batch.students.map(String)) {
      if (!requested.has(student)) continue;
      const list = currentByStudent.get(student) ?? [];
      list.push({ id: String(batch._id), name: batch.name });
      currentByStudent.set(student, list);
    }
  }
  for (const row of enrollments) {
    const student = String(row.student);
    const list = periodsByStudent.get(student) ?? [];
    list.push(row);
    periodsByStudent.set(student, list);
  }
  return new Map(ids.map(student => {
    const currentBatches = currentByStudent.get(student) ?? [];
    const currentIds = new Set(currentBatches.map(batch => batch.id));
    const periods = periodsByStudent.get(student) ?? [];
    const transfers = periods.filter(row => row.transferFrom && row.joinedAt).map(row => ({
      from: { id: String(row.transferFrom), name: row.transferFromName ?? null },
      to: { id: String(row.batch), name: row.transferToName ?? null },
      transferredAt: row.joinedAt,
      actorId: row.addedBy ? String(row.addedBy) : null,
      actorName: row.addedBy ? actorNames.get(String(row.addedBy)) ?? null : null,
    }));
    return [student, {
      currentBatches,
      periods,
      previousBatches: [...new Set(periods.map(row => String(row.batch)))].filter(id => !currentIds.has(id))
        .map(id => ({ id, name: names.get(id) ?? null })),
      transfers,
      lastTransferAt: transfers[0]?.transferredAt ?? null,
    }];
  }));
}
