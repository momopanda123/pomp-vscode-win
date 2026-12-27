---
name: vs-project
description: ".NET and MSBuild projects in VS Code: SDK-style vs legacy .csproj, TargetFramework(s), LangVersion, Nullable, Directory.Build.props, NuGet and .sln/.slnx. Read for .NET project changes or restore/build/target-framework errors."
---

# .NET projects in VS Code (pomp)

A workspace folder need not contain a .NET project or a solution. Identify the target project first. If there is no solution, use the project file as the target. Do not apply MSBuild conventions to other project types.

Use only tools available in this conversation. For ordinary text edits to a saved project file, use the normal disk tools even when it is open. If VS Code reports unsaved changes to that file, use `read_buffer` and `edit_buffer_hashline` when both are callable; otherwise ask the user to save it first. If you cannot make an authorized change, describe it instead; never substitute a shell command or a different tool to bypass a restriction.

When available, `query_solution` shows the workspace structure, `get_msbuild_properties` runs `dotnet msbuild` after approval and may execute project code (not available in plan-only or read-only mode), and `add_project_file` creates a new project file after approval; it does not register an existing file. Use available VS Code diagnostics (`read_error_list`) for unsaved changes. Use a configured build (`build_solution` when available) or an approved project-specific build for saved changes. Only output captured by POMP is available through `read_output_window`, if offered.

## SDK-style vs legacy
- **SDK-style**: `<Project Sdk="Microsoft.NET.Sdk">` (also `.Web`, `.Worker`, `.Razor`, `.BlazorWebAssembly`). By default C# files are globbed recursively, excluding `bin/` and `obj/`; do not add `<Compile Include>` for a file already matched (NETSDK1022). When the project disables default compile items, follow its explicit item list instead. A nested project's files are globbed by the parent unless excluded, e.g. `<Compile Remove="Sub\**" />`.
- **Legacy** (.NET Framework era): `<Project ToolsVersion=... xmlns=".../msbuild/2003">`, `<Import ...Microsoft.CSharp.targets>`, one `<Compile Include>` per file, `<Reference>` + `HintPath`, `packages.config`, `Properties\AssemblyInfo.cs`, `<TargetFrameworkVersion>v4.8</TargetFrameworkVersion>`. Added/removed files must be reflected in the csproj. Legacy projects may need MSBuild from Build Tools for Windows and appropriate targeting packs rather than `dotnet build`.

## TargetFramework, LangVersion, Nullable
- `<TargetFramework>net8.0</TargetFramework>`; multi-target with `<TargetFrameworks>net8.0;net48</TargetFrameworks>` (plural, `;`-separated; per-TFM `Condition="'$(TargetFramework)'=='net48'"`; symbols `NET8_0_OR_GREATER`, `NETFRAMEWORK`, `NETSTANDARD2_0`). Monikers: `net10.0`/`net9.0`/`net8.0` (modern .NET), `netstandard2.0`/`2.1`, `net48`/`net472` (.NET Framework), `net8.0-windows` (+ `UseWPF`/`UseWindowsForms`).
- Default C# version by TFM: net10 = 14, net9 = 13, net8 = 12, net7 = 11, net6 = 10, net5 = 9, netcoreapp3.x/netstandard2.1 = 8, .NET Framework/netstandard2.0 = 7.3. Override with `<LangVersion>` (`latest`, `preview`, `12.0`); new syntax on old runtimes can still need polyfills (records/`init` need `IsExternalInit`).
- `<Nullable>enable</Nullable>` turns on nullable reference analysis (CS86xx warnings; off unless the template or a props file set it). `<ImplicitUsings>enable</ImplicitUsings>` (net6+) adds global usings. `TreatWarningsAsErrors`, `WarningsAsErrors`, `NoWarn` control diagnostics.

## Properties and items
- Properties: `OutputType` (Exe/WinExe/Library), `AssemblyName`, `RootNamespace`, `Version`, `IsPackable`, `AllowUnsafeBlocks`, `DefineConstants`, `PlatformTarget`, `RuntimeIdentifier`. Last assignment wins; `Condition="'$(Configuration)'=='Debug'"`.
- Items: `PackageReference`, `ProjectReference Include="..\Lib\Lib.csproj"`, `FrameworkReference`, `Reference` (legacy), `None|Content|EmbeddedResource` with `Include|Update|Remove` (`<None Update="a.json"><CopyToOutputDirectory>PreserveNewest</CopyToOutputDirectory></None>`), `Using`, `InternalsVisibleTo`. `$(SolutionDir)` is empty when a lone project is built.

## Shared build files (nearest ancestor wins; only the first found is imported)
- `Directory.Build.props` (evaluated before the project body: defaults, the csproj may override) and `Directory.Build.targets` (after). Chain to a parent with `<Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" />`.
- `Directory.Packages.props` (central package management): `<ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>` + `<PackageVersion Include="X" Version="1.2.3" />`; `PackageReference` must then omit `Version` (NU1008) or use `VersionOverride`.
- `global.json` (pins the SDK: `sdk.version`, `rollForward`), `nuget.config` (sources, `packageSourceMapping`), `.editorconfig`, `packages.lock.json`.

## NuGet
- Modern: `PackageReference` in the csproj (minimum `1.2.3`, exact `[1.2.3]`, floating `1.*`, range `[1.0,2.0)`; `PrivateAssets="all"` for analyzers/dev-only); restore writes `obj/project.assets.json`. Legacy: `packages.config` + `packages\` + `HintPath`. When offered, use `manage_nuget` to inspect packages or request an approved change to one project and package. Verify restore and build separately.
- Common errors: NU1101/NU1102 package or version not found (check sources), NU1605 downgrade, NETSDK1004 assets file missing (restore), NETSDK1045 SDK too old for the TFM (`global.json`/install SDK), MSB3644 targeting pack missing, MSB3277 assembly version conflict.

## Solutions
- `.sln` (text, CRLF): `Project("{type-guid}") = "Name", "rel\path.csproj", "{project-guid}"` ... `EndProject`, then `GlobalSection(SolutionConfigurationPlatforms | ProjectConfigurationPlatforms | NestedProjects)`. Type GUIDs: `{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}` C# legacy, `{9A19103F-16F7-4668-BE54-9A1E7A4F7556}` C# SDK-style, `{2150E333-8FDC-42A3-9474-1A3956D46DE8}` solution folder. Do not invent GUIDs for existing projects.
- `.slnx` (XML, .NET SDK 9.0.200+): `<Solution><Folder Name="/src/"><Project Path="src/App/App.csproj" /></Folder></Solution>`; no GUIDs.

## Extension packages
A `.vsix` can be a VS Code extension or a Windows IDE package. A VS Code extension is defined by `package.json` (`engines.vscode`, `contributes`, extension entry point); it does not use `source.extension.vsixmanifest`, `VSSDK` or `DTE`. Inspect the repository's build and packaging scripts before choosing the toolchain.
