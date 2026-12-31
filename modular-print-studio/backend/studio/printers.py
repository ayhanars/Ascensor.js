import json
from pathlib import Path

from pydantic import BaseModel, Field

from .errors import ParameterError

PROFILES = {p["id"]: p for p in json.loads((Path(__file__).parent / "printers.json").read_text())["printers"]}


class CustomPrinter(BaseModel):
    x: float = Field(ge=80, le=1000)
    y: float = Field(ge=80, le=1000)
    z: float = Field(ge=40, le=1000)


class PrinterChoice(BaseModel):
    profile_id: str = "creality-ender-3"
    custom: CustomPrinter | None = None  # used when profile_id is "custom"
    nozzle: float = Field(0.4, ge=0.2, le=1.2)
    bed_clearance: float = Field(5.0, ge=0, le=30)

    def volume(self) -> tuple[float, float, float]:
        """Usable build volume after keeping clear of the bed edges."""
        if self.profile_id == "custom":
            if self.custom is None:
                raise ParameterError("printer", "Enter your printer's build size.")
            x, y, z = self.custom.x, self.custom.y, self.custom.z
        elif self.profile_id in PROFILES:
            x, y, z = (PROFILES[self.profile_id][k] for k in "xyz")
        else:
            raise ParameterError("printer", "This printer is not in our list. Choose another or enter its size.")
        return x - 2 * self.bed_clearance, y - 2 * self.bed_clearance, z
