{
  description = "Widgets flake";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs, ... }@inputs:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; };
    in {
      packages.${system}.default = pkgs.callPackage ./package.nix { };
      devShells.${system}.default = pkgs.mkShell {
        packages = with pkgs; [ cmake ninja ];
        shellHook = ''
          echo "entering ${system} shell"
          export PATH=$PWD/bin:$PATH
        '';
      };
    };
}
