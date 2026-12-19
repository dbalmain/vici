// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity >=0.8.4 <0.9.0;
pragma abicoder v2;

import * as Lib from "./Lib.sol";
import "./Base.sol" as Base;

type Price is uint128;

uint256 constant MAX_SUPPLY = 1_000_000 * 10 ** 18;

using {add as +} for Price global;

function add(Price a, Price b) pure returns (Price) {
    return Price.wrap(Price.unwrap(a) + Price.unwrap(b));
}

/**
 * @notice A minimal token.
 * @dev Multi-line NatSpec.
 */
abstract contract Token is IERC20, Base.Owned {
    string public name = "Widget";
    string internal symbol = unicode"WGT ✓";
    bytes32 private constant SALT = hex"deadbeef";
    address payable public treasury = payable(0x5B38Da6a701c568545dCfcB03FcB875f56beddC4);
    uint public lockup = 2 days + 30 minutes;
    uint public price = 0.01 ether + 5 gwei + 1 wei;
    int8 private delta = -1;
    bool public paused;

    mapping(address owner => mapping(address spender => uint256)) private _allowances;
    uint256[] public history;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Note(string) anonymous;

    function transfer(address to, uint256 value) public virtual override returns (bool) {
        _move(msg.sender, to, value);
        return true;
    }

    function totalSupply() external view virtual returns (uint256);

    function _move(address from, address to, uint256 value) internal {
        require(to != address(0), "zero\taddress\n");
        (bool ok, bytes memory data) = to.call{value: 0, gas: 5000}("");
        (, uint256 second) = split(value);
        delete history;
        history.push(value);
        uint256 last = history[history.length - 1];
        uint256 mask = (value << 2) >> 1 & 0xff | ~value ^ 3;
        bool both = ok && !paused || data.length > 0;
        value += last % 7;
        value -= second;
        value *= 2;
        value /= 2;
        emit Transfer(from, to, value);
        Token t = new Child{salt: SALT}();
        bytes4 sel = this.transfer.selector;
        uint256 maxv = type(uint256).max;
        bytes memory enc = abi.encodeWithSignature("f(uint256)", mask);
        string memory s = 'single quoted';
        assert(both || sel != bytes4(0) || maxv > 0 || enc.length > 0 || address(t) != address(0) || bytes(s).length > 0);
    }

    function split(uint256 v) internal pure returns (uint256 a, uint256 b) {
        a = v / 2;
        b = v - a;
        do { a--; } while (a > b);
        while (true) { break; }
        if (a > 1) { a = 1; } else if (a == 0) { a = 2; } else { a = 3; }
    }
}

contract Child is Token(1) {
    function totalSupply() external pure override returns (uint256) { return MAX_SUPPLY; }
}
