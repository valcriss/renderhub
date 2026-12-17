import { randomBytes, scrypt as callbackScrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';

const login = process.env.ADMIN_LOGIN ?? 'admin';
if (!/^[A-Za-z0-9._-]{1,128}$/.test(login)) throw new Error('Invalid ADMIN_LOGIN');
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
  const salt = randomBytes(32);
  const derived = await promisify(callbackScrypt)(password, salt, 64) as Buffer;
  const passwordHash = `scrypt$16384$8$1$${salt.toString('base64')}$${derived.toString('base64')}`;
  await prisma.adminAccount.create({ data: { login, passwordHash } });
  console.log('Initial administrator created');
} finally {
  await prisma.$disconnect();
}
