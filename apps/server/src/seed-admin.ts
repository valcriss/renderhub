import { PrismaClient } from '@prisma/client';
import { normalizeEmail } from './admin-auth.js';
import { hashPassword } from './password.js';

const email = normalizeEmail(process.env.ADMIN_EMAIL ?? '');
if (email.length > 254 || !/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error('Set ADMIN_EMAIL to a valid address');
if (!process.env.DATABASE_URL) throw new Error('Missing DATABASE_URL');
if (process.stdin.isTTY) throw new Error('Provide the initial password on standard input');

let password = '';
for await (const chunk of process.stdin) password += chunk.toString();
password = password.replace(/\r?\n$/, '');
if (password.length < 20) throw new Error('Initial password must contain at least 20 characters');

const prisma = new PrismaClient();
try {
  const existing = await prisma.adminAccount.count();
  if (existing !== 0) throw new Error('An administrator already exists');
  const passwordHash = await hashPassword(password);
  await prisma.$transaction([
    prisma.adminAccount.create({ data: { email, passwordHash } }),
    prisma.auditEvent.create({ data: { type: 'admin.created', adminId: 1 } }),
  ]);
  console.log('Initial administrator created');
} finally {
  await prisma.$disconnect();
}
