class ParameterError(ValueError):
    """A user-fixable problem with one parameter. The message is shown as is."""

    def __init__(self, field: str, message: str):
        super().__init__(message)
        self.field = field
        self.message = message
