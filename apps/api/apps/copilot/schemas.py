import re
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from apps.schemas.validators import VALID_FIELD_TYPES, validate_regex_pattern

SNAKE_CASE_RE = re.compile(r"^[a-z][a-z0-9_]{0,63}$")


def slugify_identifier(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", text.strip().lower()).strip("_")
    if not slug or not slug[0].isalpha():
        slug = f"obj_{slug}" if slug else "custom_object"
    return slug[:64]


class FieldProposalInput(BaseModel):
    name: str = Field(..., description="Snake_case identifier for the field, e.g. 'ticket_code'")
    label: str | None = Field(default=None, description="Human-readable label for forms/tables")
    type: Literal["text", "number", "boolean", "date", "enum", "reference", "list"] = Field(
        ..., description="SchemaLoom field data type"
    )
    required: bool = Field(
        default=False, description="Whether field is required on record creation"
    )
    unique: bool = Field(
        default=False, description="Whether field enforces HMAC-hashed tenant uniqueness"
    )
    default: Any = Field(default=None, description="Optional default value")
    options: list[str] | None = Field(default=None, description="Allowed choices when type='enum'")
    target_type: str | None = Field(
        default=None, description="Referenced object slug when type='reference'"
    )
    item_type: Literal["text", "number", "reference", "enum"] | None = Field(
        default=None, description="Element type when type='list'"
    )
    validation_rules: dict[str, Any] | None = Field(
        default=None,
        description="Optional constraints: min_length, max_length, pattern (RE2), minimum, maximum",
    )
    ui_hints: dict[str, Any] | None = Field(
        default=None, description="Optional UI hints: placeholder, help_text"
    )

    @field_validator("name")
    @classmethod
    def validate_field_name(cls, v: str) -> str:
        normalized = slugify_identifier(v)
        if not SNAKE_CASE_RE.match(normalized):
            raise ValueError(f"Invalid field identifier '{v}'")
        return normalized

    @field_validator("type")
    @classmethod
    def validate_type(cls, v: str) -> str:
        if v not in VALID_FIELD_TYPES:
            raise ValueError(f"Unsupported field type '{v}'")
        return v

    @model_validator(mode="after")
    def validate_type_requirements(self) -> "FieldProposalInput":
        if self.type == "enum" and (not self.options or len(self.options) == 0):
            raise ValueError(f"Enum field '{self.name}' requires a non-empty 'options' list")
        if self.type == "reference" and not self.target_type:
            raise ValueError(f"Reference field '{self.name}' requires 'target_type'")
        if self.validation_rules and self.validation_rules.get("pattern"):
            validate_regex_pattern(str(self.validation_rules["pattern"]))
        if not self.label:
            self.label = self.name.replace("_", " ").title()
        return self


class WorkflowTransitionInput(BaseModel):
    name: str
    from_state: str
    to_state: str
    roles: list[str] = Field(default_factory=lambda: ["admin", "editor"])
    conditions: dict[str, Any] | None = None


class WorkflowProposalInput(BaseModel):
    initial_state: str = "draft"
    states: list[str] = Field(default_factory=lambda: ["draft", "submitted", "approved"])
    transitions: list[WorkflowTransitionInput] = Field(default_factory=list)


class ProposeObjectSchemaInput(BaseModel):
    name: str = Field(
        ..., min_length=2, max_length=80, description="Display name e.g. 'Support Ticket'"
    )
    slug: str | None = Field(
        default=None, description="Optional URL-safe slug e.g. 'support_ticket'"
    )
    description: str = Field(default="", max_length=300)
    fields: list[FieldProposalInput] = Field(..., min_length=1, max_length=30)
    unique_keys: list[str] = Field(
        default_factory=list,
        description="Optional list of field names that should enforce uniqueness",
    )
    workflow: WorkflowProposalInput | None = Field(
        default=None, description="Optional finite-state workflow definition"
    )
    permissions: dict[str, Any] | None = Field(
        default=None, description="Optional role-based field_permissions matrix"
    )

    @model_validator(mode="after")
    def finalize_schema(self) -> "ProposeObjectSchemaInput":
        self.slug = slugify_identifier(self.slug or self.name)
        seen: set[str] = set()
        unique_set = {slugify_identifier(k) for k in self.unique_keys}

        for f in self.fields:
            if f.name in seen:
                raise ValueError(f"Duplicate field name '{f.name}'")
            seen.add(f.name)
            if f.name in unique_set:
                f.unique = True

        for uk in unique_set:
            if uk not in seen:
                raise ValueError(f"unique_keys references unknown field '{uk}'")

        return self


class QueryTenantRecordsInput(BaseModel):
    object_type: str = Field(..., description="Custom object slug e.g. 'invoice'")
    filters: dict[str, Any] = Field(
        default_factory=dict,
        description="Optional equality or comparison filters e.g. {'state': 'submitted', 'amount__gte': 1000}",
    )
    sort_by: str = Field(default="_id", description="Field to sort by")
    sort_direction: Literal["asc", "desc"] = Field(default="desc")
    limit: int = Field(default=10, ge=1, le=20)


class CreateTenantRecordsInput(BaseModel):
    object_type: str = Field(..., description="Published custom object slug to insert records into")
    records: list[dict[str, Any]] = Field(
        ...,
        min_length=1,
        max_length=20,
        description="List of record payload objects matching schema",
    )
