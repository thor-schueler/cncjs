import PropTypes from 'prop-types';
import React, { PureComponent } from 'react';
import LengthInput from '../Probe/LengthInput';

// An input for a setting that is saved while the user types. A value that is not finished or not valid
// ("-", or 0 where 0 is not allowed) stays in the input and is not saved.
class SettingInput extends PureComponent {
  static propTypes = {
    // The other props go to LengthInput
    value: PropTypes.number,
    min: PropTypes.number,
    onChange: PropTypes.func.isRequired
  };

  state = {
    // The typed value while it is not valid; undefined otherwise. null is a text that is not a number.
    invalidValue: undefined
  };

  componentWillReceiveProps(nextProps) {
    if (nextProps.value !== this.props.value) {
      this.setState({ invalidValue: undefined });
    }
  }

  handleChange = (value) => {
    const { min = -Infinity, onChange } = this.props;
    const isValid = (value !== null) && (value >= min);
    this.setState({ invalidValue: isValid ? undefined : value });
    if (isValid) {
      onChange(value);
    }
  };

  render() {
    const { value, ...props } = this.props;
    const { invalidValue } = this.state;

    return (
      <LengthInput
        {...props}
        value={invalidValue === undefined ? value : invalidValue}
        onChange={this.handleChange}
      />
    );
  }
}

export default SettingInput;
