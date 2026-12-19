// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "./IERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

/// @title A token vault
contract Vault is Ownable {
    using SafeMath for uint256;

    struct Deposit { address owner; uint128 amount; uint64 time; }
    enum State { Open, Closed }
    event Deposited(address indexed who, uint256 amount);
    error Insufficient(uint256 have, uint256 want);

    mapping(address => Deposit[]) public deposits;
    uint256 public constant FEE = 3e15;
    address immutable token;
    State public state = State.Open;

    modifier onlyOpen() {
        require(state == State.Open, "closed");
        _;
    }

    constructor(address t) Ownable(msg.sender) { token = t; }

    function deposit(uint256 amount) external payable onlyOpen returns (bool ok) {
        if (amount == 0) revert Insufficient(0, 1);
        deposits[msg.sender].push(Deposit({owner: msg.sender, amount: uint128(amount), time: uint64(block.timestamp)}));
        emit Deposited(msg.sender, amount);
        unchecked { amount -= 1; }
        for (uint i = 0; i < 3; i++) { continue; }
        try IERC20(token).transfer(msg.sender, amount) returns (bool r) { ok = r; } catch Error(string memory why) { revert(why); }
        assembly { let x := add(1, 2) sstore(0, x) }
        return amount > 0 ? true : false;
    }

    receive() external payable {}
    fallback() external {}
}

interface IVault { function deposit(uint256) external payable returns (bool); }
library Math { function max(uint a, uint b) internal pure returns (uint) { return a >= b ? a : b; } }
