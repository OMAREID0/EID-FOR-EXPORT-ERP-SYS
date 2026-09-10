import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/ledgers")({
  component: () => <Navigate to="/reports" />,
});
