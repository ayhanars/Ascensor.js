/** A problem whose message can be shown to the person as it is. */
export class ApiError extends Error {
  field?: string
  constructor(message: string, field?: string) {
    super(message)
    this.field = field
  }
}
