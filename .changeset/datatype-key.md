---
"@expressive/orm": minor
"@expressive/sql": minor
"@expressive/postgres": minor
---

Breaking: a field's datatype is `datatype`, not `type`, so "type" names only an entity class. Declare it as `str({ datatype: "varchar", length: 255 })` and read it as `field.datatype`; `sql.*` shorthand is unchanged. Each helper's `Types` interface is `Datatypes` and `DataType` is `Datatype` - `str.Datatypes`, `num.Datatype`. A `Connection.Codec` lists `datatypes` and renders its schema type with `storage(field)`, applied by `_storage`.
