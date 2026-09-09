export class PlantError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "PlantError";
    this.code = code;
    this.status = status;
  }
}

export function isPlantError(e: unknown): e is PlantError {
  return e instanceof PlantError;
}
