// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "./IERC20.sol";

interface IA {
    function f() external returns (uint256);
}

interface IB {
    function f() external returns (uint256);
}

/// @title Ledger with fixed-point rates
/// @notice Exercises data locations, overrides and loops.
contract Ledger is IA, IB {
    error Unauthorized(address caller);

    struct Entry {
        uint256 amount;
        bytes32 tag;
    }

    Entry[] private entries;
    uint256[4] public slots;
    fixed128x18 internal rate;
    ufixed8x8 internal small;
    uint256 public constant WINDOW = 3 weeks + 2 hours + 30 seconds;

    // A comment inside the contract body.
    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    fallback(bytes calldata input) external returns (bytes memory) {
        return input;
    }

    event Received(address indexed from, uint256 value);

    /// @dev Reads from storage and writes through calldata.
    /// @param data The tags to record.
    function record(bytes32[] calldata data) external {
        Entry storage last = entries[entries.length - 1];
        for (uint256 i = 0; i < data.length; ++i) {
            // Inside the loop body.
            unchecked {
                last.amount += 1;
            }
            entries.push(Entry({amount: i, tag: data[i]}));
        }
        if (msg.sender == address(0)) {
            revert Unauthorized(msg.sender);
        }
    }

    function f() external pure override(IA, IB) returns (uint256) {
        uint8[3] memory xs = [1, 2, 3];
        return xs[0];
    }

    function hash(bytes memory b) internal pure returns (bytes32 h) {
        assembly {
            h := keccak256(add(b, 0x20), mload(b))
        }
    }
}
