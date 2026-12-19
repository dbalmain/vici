{ lib, stdenv, fetchurl, python3, openssl, ... }@args:

let
  # A comment inside let.
  version = "1.2.3";
  inner =
    let
      x = 1;
      y = x + 1; /* trailing block comment */
    in
    x * y;
  helpers = with lib; with builtins; {
    inherit (lib.strings) concatStringsSep hasPrefix;
    inherit version inner;
    inherit (args) "quoted" ${"dyn"};
  };
in
stdenv.mkDerivation {
  pname = "widgets";
  inherit version;

  src = fetchurl {
    # A comment inside an attribute set.
    url = "https://example.com/widgets-${version}.tar.gz";
    hash = "sha256-AAAA";
  };

  buildInputs = [
    (python3.withPackages (ps: [ ps.numpy ps.requests ]))
    openssl # a trailing comment in a list
    # a comment on its own line in a list
    (lib.optional stdenv.isLinux ./linux.patch)
  ];

  setupScript = "${./setup.sh}";
  configDir = ~/.config/widgets;
  patched = ./patches/${version}.patch;
  installPhase = ''
    source ${./env.sh}
    echo ''\$HOME is not interpolated
    cp -r . $out
  '';

  meta = with lib; {
    description = "Widgets";
    license = licenses.mit;
    platforms = platforms.unix;
  };
}
