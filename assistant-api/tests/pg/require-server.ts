export default function requireServer() {
  if (!process.env.SCS_TEST_DATABASE_URL?.trim())
    throw new Error('Set SCS_TEST_DATABASE_URL to an empty PostgreSQL database.');
}
