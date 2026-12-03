from typing import Annotated

from pydantic import Field, StringConstraints

type HexColor = Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")]
type MapColor = HexColor | Annotated[int, Field(strict=True, ge=0, lt=64)]
