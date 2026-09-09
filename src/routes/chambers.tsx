import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/chambers")({
  component: () => <Navigate to="/" />,
});
